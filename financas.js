// Finanças: gastos, ganhos, gastos fixos, cartões e faturas.
// Valores sempre em centavos (número inteiro). Tipos de item guardados (campo t):
//   card {nome,fecha,vence,desde,arq}          cartão: dia que fecha e dia que vence
//   tx   {tipo,v,desc,cat,data,pag,card,parc,ag,pago}   gasto ou ganho único (v = valor total)
//        fk: fatura fixada (compra que veio do PDF), no lugar da calculada pela data
//   fix  {tipo,v,desc,cat,dia,pag,card,inicio,fim,pagos}  repete todo mês, de inicio a fim (AAAA-MM)
//   div  {desc,v,prazo,pays:[{id,v,data}]}      dívida e pagamentos feitos; prazo '' = indefinido
//   cx   {nome,alvo,prazo,movs:[{id,v,data,tp}]}  caixinha; v negativo = retirada; tp 'ini' (já tinha) e 'aj' (correção) não contam no mês
//        conjunta: shared, people:[uuid]; cada movimento vira um item cxm {cx,v,data,tp,por} (assim ninguém apaga o do outro)
//   fat  {card,k,fecha,vence,real,ok,paga}     fatura; k = mês em que fecha (AAAA-MM)
(()=>{
const {rpc,getJ,setJ,esc,toast,parseNum,uid,ds,parse,addDays,today,MES}=BM;
const $=i=>document.getElementById(i),pad=n=>String(n).padStart(2,'0');
const CATS={gasto:['Mercado','Comida','Transporte','Casa','Contas','Assinaturas','Saúde','Lazer','Compras','Outros'],ganho:['Salário','Extra','Vendas','Outros']};
const PAGS={pix:'Pix',dinheiro:'Dinheiro',debito:'Débito',credito:'Crédito'};
let code=null,key=null,it={},pend=new Set(),ready=null,flushing=false,timer=null;
let tab='resumo',mes=today().slice(0,7),open=new Set(),form=null;

// --- datas e dinheiro ---
const addM=(m,n)=>{const[y,k]=m.split('-').map(Number);return ds(new Date(y,k-1+n,1)).slice(0,7)};
const diffM=(a,b)=>{const[x,y]=a.split('-').map(Number),[z,w]=b.split('-').map(Number);return(z-x)*12+w-y};
const dayIn=(m,d)=>{const[y,k]=m.split('-').map(Number);return m+'-'+pad(Math.min(d,new Date(y,k,0).getDate()))};
const mName=m=>MES[+m.slice(5)-1]+(m.slice(0,4)!==today().slice(0,4)?' de '+m.slice(0,4):'');
const dm=d=>d.slice(8)+'/'+d.slice(5,7);
const money=c=>(c<0?'−':'')+'R$ '+(Math.abs(c)/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const cents=s=>{const n=parseNum(s);return isFinite(n)?Math.round(n*100):NaN};
const inp=c=>c==null?'':(c/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
// campos de valor: só números, e a vírgula anda sozinha (5 -> 0,05 -> 0,59 -> 5,90)
document.addEventListener('input',e=>{
  const el=e.target;if(!el.matches||!el.matches('.fbox input[data-money]'))return;
  const colou=e.inputType==='insertFromPaste'?cents(el.value):NaN,dig=el.value.replace(/\D/g,'').slice(0,11);
  const v=colou>=0?colou:+dig,apagou=/^delete/.test(e.inputType||'');
  el.value=!dig||(apagou&&!v)?'':inp(v);
  el.setSelectionRange(el.value.length,el.value.length);
},true);

// --- consultas ---
const all=t=>Object.values(it).filter(o=>o&&!o.deleted&&o.t===t);
const cards=()=>all('card').filter(c=>!c.arq).sort((a,b)=>a.created-b.created);
const live=id=>{const o=it[id];return o&&!o.deleted?o:null};
const cardName=id=>(live(id)||{}).nome||'cartão';
const fatOf=(c,k)=>live('fat-'+c.id+'-'+k);
const closeDate=(c,k)=>(fatOf(c,k)||{}).fecha||dayIn(k,c.fecha);
const dueDate=(c,k)=>(fatOf(c,k)||{}).vence||dayIn(c.vence>c.fecha?k:addM(k,1),c.vence);
// fatura em que uma compra entra: compra no dia do fechamento já vai para a próxima
function keyOf(c,d){const m=d.slice(0,7);for(let n=-1;n<3;n++){const k=addM(m,n);if(d<closeDate(c,k))return k}return addM(m,1)}
const occurs=(f,m)=>m>=f.inicio&&(!f.fim||m<=f.fim);
const kOf=(c,o)=>o.fk||keyOf(c,o.data);
function fatItems(c,k){
  const r=[];
  for(const o of all('tx')){
    if(o.pag!=='credito'||o.card!==c.id)continue;
    const n=o.parc||1,i=diffM(kOf(c,o),k);if(i<0||i>=n)continue;
    const base=Math.floor(o.v/n);r.push({o,m:null,date:o.data,v:base+(i===0?o.v-base*n:0),label:n>1?`${i+1}/${n}`:''});
  }
  for(const f of all('fix')){
    if(f.pag!=='credito'||f.card!==c.id)continue;
    for(let n=-2;n<2;n++){const m=addM(k,n);if(occurs(f,m)&&keyOf(c,dayIn(m,f.dia))===k)r.push({o:f,m,date:dayIn(m,f.dia),v:f.v,label:'fixo'})}
  }
  return r.sort((a,b)=>a.date.localeCompare(b.date));
}
function fatura(c,k){
  const itens=fatItems(c,k),soma=itens.reduce((a,x)=>a+x.v,0),f=fatOf(c,k)||{},fecha=closeDate(c,k);
  return{c,k,itens,soma,v:f.real!=null?f.real:soma,real:f.real!=null?f.real:null,ok:!!f.ok,paga:!!f.paga,fecha,vence:dueDate(c,k),fechou:today()>=fecha};
}
// faturas que já fecharam (desde que o cartão foi cadastrado) e ainda não foram conferidas
function toCheck(){
  const r=[];
  for(const c of cards())for(let k=c.desde.slice(0,7);k<=addM(today().slice(0,7),1);k=addM(k,1)){const d=closeDate(c,k);if(d<=today()&&d>=c.desde&&!(fatOf(c,k)||{}).ok)r.push(fatura(c,k))}
  return r.sort((a,b)=>a.fecha.localeCompare(b.fecha));
}
const pago=o=>(o.pays||[]).reduce((a,p)=>a+p.v,0),falta=o=>Math.max(0,o.v-pago(o));
const movs=o=>o.shared?all('cxm').filter(m=>m.cx===o.id):o.movs||[],tem=o=>movs(o).reduce((a,m)=>a+m.v,0);
const comQuem=o=>(o.people||[]).filter(p=>p!==BM.me()).map(BM.pName).join(', ')||'outra pessoa';
const meu=(o,m)=>!o.shared||m.por===BM.me();
// tudo o que pesa no mês. Compra no crédito pesa no mês em que a fatura vence, dentro da fatura.
function month(M){
  const g=[],h=[];
  for(const o of all('tx')){
    if(o.data.slice(0,7)!==M||(o.tipo==='gasto'&&o.pag==='credito'))continue;
    (o.tipo==='ganho'?h:g).push({kind:'tx',o,v:o.v,date:o.data,m:null,paid:!!o.pago,bill:!!o.ag});
  }
  for(const f of all('fix')){
    if(!occurs(f,M)||(f.tipo==='gasto'&&f.pag==='credito'))continue;
    (f.tipo==='ganho'?h:g).push({kind:'fix',o:f,v:f.v,date:dayIn(M,f.dia),m:M,paid:!!(f.pagos||{})[M],bill:true});
  }
  for(const c of all('card'))for(let n=-2;n<1;n++){const x=fatura(c,addM(M,n));if(x.vence.slice(0,7)===M&&x.v)g.push({kind:'fat',x,v:x.v,date:x.vence,paid:x.paga,bill:true})}
  // dívida: cada pagamento pesa no mês em que foi feito; o que falta pesa no mês do prazo (ou no atual, se já venceu); sem prazo, não pesa em mês nenhum
  for(const o of all('div')){
    for(const p of o.pays||[])if(p.data.slice(0,7)===M)g.push({kind:'dpay',o,v:p.v,date:p.data,paid:true,bill:false});
    const f=falta(o),now=today().slice(0,7),pz=o.prazo.slice(0,7);if(f&&pz&&(pz<now?now:pz)===M)g.push({kind:'div',o,v:f,date:o.prazo,paid:false,bill:true});
  }
  const by=(a,b)=>a.date.localeCompare(b.date),sum=l=>l.reduce((a,e)=>a+e.v,0);
  g.sort(by);h.sort(by);return{g,h,gastos:sum(g),ganhos:sum(h),saldo:sum(h)-sum(g),guard:all('cx').reduce((a,o)=>a+movs(o).reduce((x,m)=>x+(!m.tp&&meu(o,m)&&m.data.slice(0,7)===M?m.v:0),0),0)};
}

// --- telas ---
const nameOf=o=>o.desc||o.cat;
const how=o=>o.tipo==='ganho'?o.cat:[o.cat,PAGS[o.pag]+(o.card?' '+cardName(o.card):'')].join(' · ');
const txRow=(o,v,date,m,extra,inCard)=>`<button type="button" class="frow" data-f="edit" data-id="${o.id}" data-m="${m||''}"><span>${esc(nameOf(o))}<small>${dm(date)} · ${esc(inCard?o.cat:how(o))}${o.t==='fix'?' · fixo':''}${extra?' · '+extra:''}</small></span><b>${money(v)}</b></button>`;
const itemsHtml=x=>`<div class="fitens">${x.itens.map(i=>txRow(i.o,i.v,i.date,i.m,i.label==='fixo'?'':i.label&&'parcela '+i.label,true)).join('')||'<p class="fnote">Nenhuma compra lançada nesta fatura.</p>'}${x.real!=null&&x.real!==x.soma?`<div class="frow"><span>Diferença para o valor real<small>o app somou ${money(x.soma)}</small></span><b>${money(x.real-x.soma)}</b></div>`:''}<div class="acts"><button type="button" class="btn alt" data-f="fat" data-c="${x.c.id}" data-k="${x.k}">${x.fechou?(x.ok?'Corrigir valor ou datas':'Conferir fatura'):'Mudar datas'}</button></div></div>`;
const fatState=x=>x.paga?'paga':!x.fechou?`fecha ${dm(x.fecha)}`:x.ok?'conferida':'fechou, falta conferir';
function fatRow(x,title){const id=x.c.id+x.k;return`<button type="button" class="frow" data-f="open" data-id="${id}" aria-expanded="${open.has(id)}"><span>${title}<small>${fatState(x)} · vence ${dm(x.vence)}</small></span><b>${money(x.v)}</b></button>${open.has(id)?itemsHtml(x):''}`}
const entry=e=>e.kind==='div'||e.kind==='dpay'?`<button type="button" class="frow" data-f="godiv" data-id="${e.o.id}"><span>${esc(e.o.desc)}<small>${e.kind==='div'?'dívida · prazo '+dm(e.date):dm(e.date)+' · pagamento de dívida'}</small></span><b>${money(e.v)}</b></button>`:e.kind==='fat'?fatRow(e.x,'Fatura '+esc(e.x.c.nome)):txRow(e.o,e.v,e.date,e.m);
function billRow(e){
  const t=today(),late=!e.paid&&e.date<t,id=e.kind==='fat'?e.x.c.id+'|'+e.x.k:e.o.id;
  return`<label class="frow"><input type="checkbox" class="ck" data-f="paid" data-kind="${e.kind}" data-id="${id}" ${e.paid?'checked':''} aria-label="Marcar como paga"><span>${esc(e.kind==='fat'?'Fatura '+e.x.c.nome:nameOf(e.o))}<small class="${late?'neg':''}">${e.paid?'paga':late?'venceu '+dm(e.date):e.date===t?'vence hoje':'vence '+dm(e.date)}</small></span><b>${money(e.v)}</b></label>`;
}
function catTotals(d){
  const r={},add=(k,v)=>r[k]=(r[k]||0)+v;
  for(const e of d.g){if(e.kind!=='fat'){add(e.o.cat||'Dívidas',e.v);continue}for(const i of e.x.itens)add(i.o.cat,i.v);if(e.x.v!==e.x.soma)add('Diferença de fatura',e.x.v-e.x.soma)}
  return Object.entries(r).sort((a,b)=>b[1]-a[1]);
}
function resumo(d){
  const bills=d.g.filter(e=>e.bill),cats=catTotals(d),max=Math.max(1,...cats.map(c=>c[1])),left=bills.filter(e=>!e.paid).reduce((a,e)=>a+e.v,0);
  return`<h2>${d.saldo<0?'O mês está negativo':d.saldo>0?'O mês está positivo':'O mês está zerado'}</h2><div class="saldo ${d.saldo<0?'neg':'posi'}">${money(d.saldo)}</div>
<p class="fnote">${money(d.ganhos)} de ganhos menos ${money(d.gastos)} de gastos, contando os fixos e as faturas que vencem no mês.</p>${d.guard?`<p class="fnote">${d.guard>0?'Guardado nas caixinhas neste mês':'Retirado das caixinhas neste mês'}: <b>${money(Math.abs(d.guard))}</b>. Com isso, ${d.saldo-d.guard<0?'faltam':'ficam livres'} <b>${money(Math.abs(d.saldo-d.guard))}</b>.</p>`:''}
${bills.length?`<h2>Contas do mês${left?` · falta pagar ${money(left)}`:' · tudo pago'}</h2>${bills.map(billRow).join('')}`:''}
${cats.length?`<h2>Para onde foi</h2>${cats.map(([k,v])=>`<div class="cat"><div><span>${esc(k)}</span><b>${money(v)}</b></div><div class="bar"><i style="width:${Math.max(0,v/max*100)}%"></i></div></div>`).join('')}`:''}`;
}
function gastos(d){
  const later=all('tx').filter(o=>{if(o.tipo!=='gasto'||o.pag!=='credito'||o.data.slice(0,7)!==mes)return false;const c=live(o.card);return c&&((o.parc||1)>1||dueDate(c,kOf(c,o)).slice(0,7)!==mes)}).length;
  return(d.g.length?[...d.g].reverse().map(entry).join(''):'<p class="empty">Nenhum gasto neste mês. Toque no + para adicionar.</p>')
    +(later?`<p class="fnote">${later} ${later===1?'compra no crédito feita':'compras no crédito feitas'} em ${mName(mes)} ${later===1?'entra':'entram'} em faturas de outros meses. <button type="button" class="linkbtn" data-f="tab" data-k="cartoes">Ver cartões</button></p>`:'');
}
const ganhos=d=>d.h.length?[...d.h].reverse().map(entry).join(''):'<p class="empty">Nenhum ganho neste mês. Toque no + para adicionar.</p>';
function cartoes(){
  const l=cards();if(!l.length)return'<p class="empty">Nenhum cartão ainda. Toque no + e escolha Cartão.</p>';
  return l.map(c=>{
    const cur=keyOf(c,today()),ks=[];
    for(let n=-3;n<=24;n++){const k=addM(cur,n),x=fatura(c,k);if(n===0||(n<2?x.v:x.itens.some(i=>i.o.parc>1))||(x.fechou&&!x.ok&&x.fecha>=c.desde))ks.push(x)}
    return`<div class="cartao"><button type="button" class="frow head" data-f="card" data-id="${c.id}"><span><b>${esc(c.nome)}</b><small>fecha dia ${c.fecha} · vence dia ${c.vence}</small></span><b class="tag">Editar</b></button>${ks.map(x=>fatRow(x,x.k===cur?'Fatura atual':'Fatura de '+mName(x.vence.slice(0,7)))).join('')}</div>`;
  }).join('');
}
function dividas(){
  const T=today(),l=all('div').sort((a,b)=>!falta(a)-!falta(b)||!a.prazo-!b.prazo||a.prazo.localeCompare(b.prazo)),tot=l.reduce((a,o)=>a+falta(o),0);
  if(!l.length)return'<p class="empty">Nenhuma dívida. Toque no + e escolha Dívida.</p>';
  return`<h2>${tot?'Falta pagar no total':'Todas as dívidas quitadas'}</h2>${tot?`<div class="saldo">${money(tot)}</div>`:''}`+l.map(o=>{
    const f=falta(o),p=pago(o),late=f&&o.prazo&&o.prazo<T,n=o.prazo?diffM(T.slice(0,7),o.prazo.slice(0,7))+1:0,op=open.has(o.id);
    const st=!f?'quitada':!o.prazo?'sem prazo definido':(late?'venceu ':o.prazo===T?'vence hoje, ':'pagar até ')+dm(o.prazo)+(o.prazo.slice(0,4)!==T.slice(0,4)?'/'+o.prazo.slice(0,4):'');
    return`<div class="divida"><button type="button" class="frow" data-f="open" data-id="${o.id}" aria-expanded="${op}"><span>${esc(o.desc)}<small class="${late?'neg':''}">${st}${p&&f?` · pago ${money(p)} de ${money(o.v)}`:''}</small></span><b>${money(f||o.v)}</b></button><div class="bar"><i style="width:${Math.min(100,p/o.v*100)}%"></i></div>
${op?`<div class="fitens">${f&&!late&&n>1?`<p class="fnote">Para quitar no prazo: ${money(Math.ceil(f/n))} por mês, em ${n} meses.</p>`:''}${(o.pays||[]).map(x=>`<div class="frow"><span>Pagamento<small>${dm(x.data)}</small></span><b>${money(x.v)}</b><button type="button" class="linkbtn" data-f="delpay" data-id="${o.id}" data-p="${x.id}" aria-label="Apagar pagamento">Apagar</button></div>`).join('')}<div class="acts">${f?`<button type="button" class="btn" data-f="pay" data-id="${o.id}">Registrar pagamento</button>`:''}<button type="button" class="btn alt" data-f="div" data-id="${o.id}">Editar</button></div></div>`:''}</div>`}).join('');
}
function caixinhas(){
  const T=today(),l=all('cx').sort((a,b)=>a.created-b.created),tot=l.reduce((a,o)=>a+tem(o),0),conj=l.filter(o=>o.shared).reduce((a,o)=>a+tem(o),0);
  if(!l.length)return'<p class="empty">Nenhuma caixinha ainda. Toque no + e escolha Caixinha.</p>';
  return`<h2>Total guardado</h2><div class="saldo posi">${money(tot)}</div>${conj?`<p class="fnote">${money(conj)} ${conj===tot?'em caixinhas conjuntas':'desse total em caixinhas conjuntas'}.</p>`:''}`+l.map(o=>{
    const t=tem(o),f=o.alvo?Math.max(0,o.alvo-t):0,op=open.has(o.id),late=f&&o.prazo&&o.prazo<T,n=o.prazo?diffM(T.slice(0,7),o.prazo.slice(0,7))+1:0;
    const st=!o.alvo?'sem valor definido':!f?'objetivo alcançado':`${Math.floor(t/o.alvo*100)}% de ${money(o.alvo)}${o.prazo?` · até ${dm(o.prazo)}/${o.prazo.slice(0,4)}`:''}`;
    return`<div class="divida"><button type="button" class="frow" data-f="open" data-id="${o.id}" aria-expanded="${op}"><span>${esc(o.nome)}${o.shared?`<small class="conj">com ${esc(comQuem(o))}</small>`:''}<small class="${late?'neg':''}">${st}</small></span><b>${money(t)}</b></button>${o.alvo?`<div class="bar"><i style="width:${Math.max(0,Math.min(100,t/o.alvo*100))}%"></i></div>`:''}
${op?`<div class="fitens">${f?`<p class="fnote">Falta ${money(f)}${late?'. O prazo já passou.':n>1?`: guarde ${money(Math.ceil(f/n))} por mês, em ${n} meses.`:'.'}</p>`:''}<div class="acts"><button type="button" class="btn" data-f="mov" data-m="g" data-id="${o.id}">Guardar</button><button type="button" class="btn alt" data-f="mov" data-m="r" data-id="${o.id}">Retirar</button><button type="button" class="btn alt" data-f="cx" data-id="${o.id}">Editar</button></div>${o.shared?`<p class="fnote">${(o.people||[]).map(p=>`${p===BM.me()?'Você':esc(BM.pName(p))}: <b>${money(movs(o).reduce((a,m)=>a+(m.por===p&&m.tp!=='aj'?m.v:0),0))}</b>`).join(' · ')}</p>`:''}${[...movs(o)].sort((a,b)=>b.data.localeCompare(a.data)).map(x=>`<div class="frow"><span>${x.tp==='ini'?'Já tinha':x.tp==='aj'?'Correção do saldo':x.v<0?'Retirado':'Guardado'}<small>${dm(x.data)}${o.shared?' · '+(meu(o,x)?'você':esc(BM.pName(x.por))):''}</small></span><b>${money(x.v)}</b>${meu(o,x)?`<button type="button" class="linkbtn" data-f="delmov" data-id="${o.id}" data-p="${x.id}" aria-label="Apagar movimento">Apagar</button>`:''}</div>`).join('')}<button type="button" class="linkbtn" data-f="mov" data-m="a" data-id="${o.id}">Corrigir saldo (rendimento)</button></div>`:''}</div>`}).join('');
}
// valor do topo: sem centavos a partir de 10 mil, para caber no celular
const topo=c=>Math.abs(c)>=1e6?(c<0?'−':'')+'R$ '+Math.round(Math.abs(c)/100).toLocaleString('pt-BR'):money(c);
function render(){
  if(!code)return;
  const d=month(mes),chk=toCheck(),T=today(),now=mes===T.slice(0,7)?d:month(T.slice(0,7));
  $('finDot').hidden=!(chk.length||now.g.some(e=>e.bill&&!e.paid&&e.date<=T));
  $('finMesTxt').textContent=MES[+mes.slice(5)-1].replace(/^./,x=>x.toUpperCase())+' de '+mes.slice(0,4);
  $('finTabs').innerHTML=[['gastos','Gastos',topo(d.gastos)],['ganhos','Ganhos',topo(d.ganhos)],['resumo','Resumo',topo(d.saldo)]].map(([k,n,v])=>`<button type="button" role="tab" data-f="tab" data-k="${k}" aria-selected="${k===tab}">${n}<span class="${k==='resumo'&&d.saldo<0?'neg':''}">${v}</span></button>`).join('');
  $('finPills').innerHTML=[['cartoes','Cartões'],['dividas','Dívidas'],['caixinhas','Caixinhas'],['analisar','Analisar']].map(([k,n])=>`<button type="button" role="tab" data-f="tab" data-k="${k}" aria-selected="${k===tab}">${n}</button>`).join('');
  $('finTools').style.display=tab==='analisar'?'none':'';// o + cobriria os valores
  // não apaga a senha enquanto a pessoa digita
  if(tab==='analisar'&&an.est==='senha'&&$('anSenha')&&document.activeElement===$('anSenha')&&$('anSenha').value)return;
  const det=tab==='analisar'&&!!document.querySelector('.ancert[open]');
  $('finBody').innerHTML=(ready===false?'<p class="fnote neg">Salvo só neste aparelho: o banco ainda não foi atualizado para finanças.</p>':'')
    +chk.map(x=>`<button type="button" class="finline" data-f="fat" data-c="${x.c.id}" data-k="${x.k}"><span>${esc(x.c.nome)} fechou ${x.fecha===T?'hoje':dm(x.fecha)}: ${money(x.soma)}</span><b>Conferir</b></button>`).join('')
    +{gastos,ganhos,resumo,cartoes,dividas,caixinhas,analisar}[tab](d);
  if(det&&document.querySelector('.ancert'))document.querySelector('.ancert').open=true;
}
const go=(e)=>{
  const b=e.target.closest('[data-f]');if(!b||b.tagName==='INPUT')return;const a=b.dataset.f,d=b.dataset;
  if(a==='tab'){tab=d.k;render();scrollTo(0,0)}
  if(a==='mes'){mes=addM(mes,+d.n);render()}
  if(a==='open'){open.has(d.id)?open.delete(d.id):open.add(d.id);render()}
  if(a==='edit'&&live(d.id))openTx(live(d.id),d.m||null);
  if(a==='godiv'){tab='dividas';open.add(d.id);render();scrollTo(0,0)}
  if(a==='div')openDiv(live(d.id));
  if(a==='pay')openPay(live(d.id));
  if(a==='delpay'&&sure(b)){const o=live(d.id);save({...o,pays:o.pays.filter(p=>p.id!==d.p)});render();toast('Pagamento apagado.')}
  if(a==='cx')openCx(live(d.id));
  if(a==='mov')openMov(live(d.id),d.m);
  if(a==='delmov'&&sure(b)){
    const o=live(d.id),rest=movs(o).filter(m=>m.id!==d.p);
    if(rest.reduce((x,m)=>x+m.v,0)<0){toast('Não dá para apagar: a caixinha ficaria negativa. Apague a retirada antes.');render();return}
    o.shared?remove(d.p):save({...o,movs:rest});render();toast('Movimento apagado.');
  }
  if(a==='ancard'){if(an.card!==d.id){anVez++;an=an.est==='pronto'?{...an,card:d.id,k:kDoPdf(live(d.id),an.r.venc)}:{est:'vazio',card:d.id}}render()}
  if(a==='anpdf')$('finPdf').click();
  if(a==='ansenha'&&$('anSenha').value){const s=$('anSenha').value;$('anSenha').value='';lerPdf(s)}
  if(a==='ank'){an.k=addM(an.k,+d.n);render()}
  if(a==='anadd')anAdd();
  if(a==='anok'){const c=live(an.card),v=an.r.total!=null?an.r.total:an.r.soma;setFat(c,an.k,{ok:true,real:v});render();toast('Fatura conferida: '+money(v)+'.')}
  if(a==='card')openCard(live(d.id));
  if(a==='fat')openFat(live(d.c),d.k);
};
$('finHead').addEventListener('click',go);$('finBody').addEventListener('click',go);
$('finBody').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.id==='anSenha')$('finBody').querySelector('[data-f=ansenha]').click()});
$('finBody').addEventListener('change',e=>{
  const d=e.target.dataset;
  if(d.f==='ansel'){e.target.checked?an.fora.delete(+d.i):an.fora.add(+d.i);return render()}
  if(d.f==='ancat'){an.cats[+d.i]=e.target.value;return render()}
  if(d.f!=='paid')return;const on=e.target.checked;
  if(d.kind==='fat'){const[c,k]=d.id.split('|');setFat(live(c),k,{paga:on})}
  else if(d.kind==='div'){const o=live(d.id);addPay(o,falta(o),today());toast('Dívida quitada: '+o.desc+'.')}
  else{const o={...live(d.id)};if(d.kind==='fix')o.pagos={...o.pagos,[mes]:on};else o.pago=on;save(o)}
  render();
});
function setFat(c,k,ch){const id='fat-'+c.id+'-'+k;save({...(live(id)||{id,t:'fat',card:c.id,k}),...ch})}

// --- janelas ---
const BOX={tx:'finTx',card:'finCard',fat:'finFat',div:'finDiv',cx:'finCx'};
function show(n){form=n;for(const k in BOX)$(BOX[k]).hidden=k!==n;$('finVeil').hidden=!n;document.body.classList.toggle('fopen',!!n);if(!n)render()}
function closeForm(){if(form==='card'&&back){back=false;show('tx');drawTx();return}back=false;show(null)}
function menu(on){$('finMenu').hidden=!on;$('finAdd').setAttribute('aria-expanded',on);$('finVeil').hidden=!on&&!form}
$('finAdd').addEventListener('click',()=>menu($('finMenu').hidden));
$('finMenu').addEventListener('click',e=>{const b=e.target.closest('[data-n]');if(!b)return;menu(false);b.dataset.n==='cx'?openCx(null):b.dataset.n==='div'?openDiv(null):b.dataset.n==='card'?openCard(null):openTx(null,null,b.dataset.n)});
$('finVeil').addEventListener('click',()=>$('finMenu').hidden?closeForm():menu(false));
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('finMenu').hidden)menu(false);else if(form)closeForm()}});
$('finMenuBtn').addEventListener('click',()=>$('menuBtn').click());
const err=(f,m,el)=>{$(f).querySelector('.err').textContent=m;if(el)el.focus()};
const chip=(k,v,n,on)=>`<button type="button" data-${k}="${v}" aria-pressed="${on}">${esc(n)}</button>`;
// apagar pede um segundo toque
function sure(b){if(b.dataset.sure)return true;b.dataset.sure=1;b.textContent='Toque de novo para apagar';b.style.color='var(--red)';return false}
const delBtn=t=>`<button type="button" class="linkbtn" data-x="del">${t}</button>`;

// gasto ou ganho (único ou fixo)
let tx=null,back=false;
function openTx(o,m,tipo){
  const T=today();
  tx=o?{orig:o,m,tipo:o.tipo,pag:o.pag||'pix',card:o.card||null,fixo:o.t==='fix'}:{orig:null,m:null,tipo,pag:'pix',card:null,fixo:false};
  const g=tx.tipo==='gasto',date=!o?(mes===T.slice(0,7)?T:mes+'-01'):o.t==='fix'?dayIn(m,o.dia):o.data;
  $('finTx').innerHTML=`<h2>${o?'Editar':'Novo'} ${tx.tipo}</h2>
<label>Valor${g?' total':''}<input type="text" class="big" id="fV" inputmode="numeric" data-money placeholder="0,00" autocomplete="off" value="${o?inp(o.v):''}"></label>
<label>Descrição<input type="text" id="fD" placeholder="${g?'Ex.: mercado, aluguel':'Ex.: salário'}" autocomplete="off" value="${o?esc(o.desc):''}"></label>
<div class="two"><label><span id="fDtL"></span><input type="date" id="fDt" value="${date}"></label>
<label>Categoria<select id="fC">${CATS[tx.tipo].map(c=>`<option${(o?o.cat:'Outros')===c?' selected':''}>${c}</option>`).join('')}</select></label></div>
<div><button type="button" class="tgl" data-x="fixo">${g?'Gasto fixo, todo mês':'Ganho fixo, todo mês'}</button></div>
${g?`<div><p class="info" style="margin-bottom:6px">Como pagou?</p><div class="chips" id="fP"></div></div><div id="fK"></div><label id="fNw">Parcelas<select id="fN">${Array.from({length:Math.max(24,o&&o.parc||0)},(_,i)=>`<option value="${i+1}"${(o&&o.parc||1)===i+1?' selected':''}>${i?i+1+' vezes':'À vista'}</option>`).join('')}</select></label>`:''}
<p class="info" id="fI"></p><p class="info err"></p>
<div class="acts"><button class="btn" type="submit">Salvar</button><button class="btn alt" type="button" data-x="close">Cancelar</button>${o?delBtn('Apagar'):''}</div>`;
  show('tx');drawTx();if(!o)$('fV').focus();
}
function drawTx(){
  const g=tx.tipo==='gasto',date=$('fDt').value,l=cards();
  $('finTx').querySelector('[data-x=fixo]').setAttribute('aria-pressed',tx.fixo);
  $('fDtL').textContent=tx.fixo?(g?'Primeira cobrança':'Primeira data'):g?'Data da cobrança':'Data';
  let info=tx.fixo&&date?`Repete todo dia ${+date.slice(8)}${tx.orig&&tx.orig.t==='fix'?`. A mudança vale de ${mName(tx.m)} em diante.`:'.'}`:'';
  if(g){
    // cartão de um gasto antigo continua na lista mesmo se o cartão foi apagado
    if(tx.card&&!l.some(c=>c.id===tx.card)&&live(tx.card))l.push(live(tx.card));
    const cred=tx.pag==='credito',usa=cred||tx.pag==='debito';
    $('fP').innerHTML=Object.entries(PAGS).map(([k,n])=>chip('pag',k,n,tx.pag===k)).join('');
    if(cred&&!tx.card&&l.length===1)tx.card=l[0].id;
    $('fK').innerHTML=usa?`<p class="info" style="margin-bottom:6px">Qual cartão?${cred?'':' (opcional)'}</p><div class="chips">${l.map(c=>chip('card',c.id,c.nome,tx.card===c.id)).join('')}<button type="button" data-x="newcard">+ Cartão</button></div>`:'';
    $('fNw').hidden=!cred||tx.fixo;
    const c=cred&&live(tx.card);
    if(c&&date){const og=tx.orig,x=dueDate(c,og&&og.fk&&og.card===tx.card&&og.data===date&&!tx.fixo?og.fk:keyOf(c,date)),n=tx.fixo?1:+$('fN').value,v=cents($('fV').value);info+=`${info?' ':''}${n>1?`${n} vezes${v>0?' de '+money(Math.floor(v/n)):''}, a primeira`:'Entra'} na fatura do ${c.nome} que vence ${dm(x)}.`}
  }
  $('fI').textContent=info;
}
$('finTx').addEventListener('input',()=>drawTx());
$('finTx').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;const d=b.dataset;
  if(d.pag){tx.pag=d.pag;drawTx()}
  if(d.card){tx.card=tx.card===d.card&&tx.pag!=='credito'?null:d.card;drawTx()}
  if(d.x==='fixo'){tx.fixo=!tx.fixo;drawTx()}
  if(d.x==='newcard'){back=true;openCard(null)}
  if(d.x==='close')closeForm();
  if(d.x==='del'&&sure(b)){const o=tx.orig;if(o.t==='fix'&&o.inicio<tx.m){save({...o,fim:addM(tx.m,-1)});toast('Não será mais cobrado de '+mName(tx.m)+' em diante.')}else{remove(o.id);toast('Apagado.')}closeForm()}
});
$('finTx').addEventListener('submit',e=>{
  e.preventDefault();const v=cents($('fV').value),date=$('fDt').value,g=tx.tipo==='gasto',o=tx.orig;
  if(!(v>0))return err('finTx','Digite o valor (ex.: 59,90).',$('fV'));
  if(!date)return err('finTx','Escolha a data.',$('fDt'));
  const card=g&&(tx.pag==='credito'||tx.pag==='debito')&&live(tx.card)?tx.card:null;
  if(g&&tx.pag==='credito'&&!card)return err('finTx','Escolha o cartão.');
  const n={id:uid(),tipo:tx.tipo,v,desc:$('fD').value.trim(),cat:$('fC').value,created:Date.now(),...(g?{pag:tx.pag,card}:{})};
  if(tx.fixo){Object.assign(n,{t:'fix',dia:+date.slice(8),inicio:date.slice(0,7),fim:null,pagos:{}})}
  else{Object.assign(n,{t:'tx',data:date,parc:g&&tx.pag==='credito'?+$('fN').value:1,ag:g&&tx.pag!=='credito'&&(date>today()||!!(o&&o.ag))})}
  if(o){
    n.created=o.created;
    if(o.fk&&n.t==='tx'&&n.pag==='credito'&&n.card===o.card&&n.data===o.data)n.fk=o.fk;
    if(o.t==='fix'){
      if(n.t==='fix'){n.fim=o.fim&&o.fim>=n.inicio?o.fim:null;if(n.inicio<tx.m)n.inicio=tx.m;n.pagos=Object.fromEntries(Object.entries(o.pagos||{}).filter(([m])=>m>=tx.m))}
      // meses anteriores ficam como estavam; a mudança vale do mês editado em diante
      if(o.inicio<tx.m)save({...o,fim:addM(tx.m,-1)});else if(n.t==='fix')n.id=o.id;else remove(o.id);
    }else if(n.t==='tx'){n.id=o.id;n.pago=!!o.pago}else remove(o.id);
  }
  save(n);
  let m=date.slice(0,7),msg=o?'Alterado.':g?'Gasto adicionado.':'Ganho adicionado.';
  if(n.pag==='credito'){const c=live(card),x=fatura(c,n.t==='tx'?kOf(c,n):keyOf(c,date));msg=`Fatura do ${c.nome} que vence ${dm(x.vence)}: ${money(x.v)}.`}
  else if(m!==mes)msg+=' Está em '+mName(m)+'.';
  if(!o)tab=n.pag==='credito'?'cartoes':g?'gastos':'ganhos';
  closeForm();toast(msg);
});

// cartão
let cd=null;
function openCard(c){
  cd=c;
  $('finCard').innerHTML=`<h2>${c?'Editar cartão':'Novo cartão'}</h2>
<label>Nome do cartão<input type="text" id="cN" placeholder="Ex.: Nubank" autocomplete="off" value="${c?esc(c.nome):''}"></label>
<div class="two"><label>Dia que fecha a fatura<input type="text" inputmode="numeric" id="cF" placeholder="Ex.: 25" autocomplete="off" value="${c?c.fecha:''}"></label>
<label>Dia que vence<input type="text" inputmode="numeric" id="cV" placeholder="Ex.: 5" autocomplete="off" value="${c?c.vence:''}"></label></div>
<p class="info">Compras feitas no dia do fechamento entram na fatura seguinte. Não coloque o número do cartão aqui.</p><p class="info err"></p>
<div class="acts"><button class="btn" type="submit">Salvar</button><button class="btn alt" type="button" data-x="close">Cancelar</button>${c?delBtn('Apagar cartão'):''}</div>`;
  show('card');$('cN').focus();
}
$('finCard').addEventListener('click',e=>{
  const b=e.target.closest('button'),x=b&&b.dataset.x;if(x==='close')closeForm();
  if(x==='del'&&sure(b)){save({...cd,arq:true});closeForm();toast('Cartão apagado. As compras já lançadas continuam nas contas.')}
});
$('finCard').addEventListener('submit',e=>{
  e.preventDefault();const nome=$('cN').value.trim(),f=+$('cF').value,v=+$('cV').value,ok=n=>Number.isInteger(n)&&n>=1&&n<=31;
  if(!nome)return err('finCard','Dê um nome ao cartão.',$('cN'));
  if(!ok(f))return err('finCard','O dia que fecha vai de 1 a 31.',$('cF'));
  if(!ok(v))return err('finCard','O dia que vence vai de 1 a 31.',$('cV'));
  if(cd&&(cd.fecha!==f||cd.vence!==v)){// faturas que já fecharam guardam as datas antigas
    const first=all('tx').filter(o=>o.card===cd.id).map(o=>o.data.slice(0,7)).concat(cd.desde.slice(0,7),all('fix').filter(o=>o.card===cd.id).map(o=>o.inicio)).sort()[0];
    for(let k=addM(first,-1);k<=today().slice(0,7);k=addM(k,1)){const a=closeDate(cd,k),b=dueDate(cd,k);if(a<=today())setFat(cd,k,{fecha:a,vence:b})}
  }
  const n=cd?{...cd,nome,fecha:f,vence:v}:{id:uid(),t:'card',nome,fecha:f,vence:v,desde:today(),created:Date.now()};
  save(n);if(back)tx.card=n.id;else if(!cd)tab='cartoes';closeForm();toast('Cartão salvo.');
});

// fatura: conferir no fechamento, valor real e datas
let ft=null;
function openFat(c,k){
  if(!c)return;const x=ft=fatura(c,k);
  $('finFat').innerHTML=`<h2>Fatura ${esc(c.nome)}</h2>
${x.fechou?`<p class="info">${x.ok?'Valor conferido:':'O app somou:'}</p><div class="saldo">${money(x.ok?x.v:x.soma)}</div>
${x.itens.length?`<details><summary class="info">Ver ${x.itens.length} ${x.itens.length===1?'lançamento':'lançamentos'}</summary><div class="fitens">${x.itens.map(i=>`<div class="frow"><span>${esc(nameOf(i.o))}<small>${dm(i.date)}${i.label?' · '+i.label:''}</small></span><b>${money(i.v)}</b></div>`).join('')}</div></details>`:''}
<p class="info">${x.ok?'Para corrigir, coloque o valor real.':'Compare com o aplicativo do cartão. Está certo?'}</p>
<div class="acts"><button type="button" class="btn" data-x="certo">${x.ok?'Usar a soma do app ('+money(x.soma)+')':'Está certo'}</button><button type="button" class="btn alt" data-x="real">Colocar valor real</button></div>
<label id="ftR" hidden>Valor real da fatura<input type="text" class="big" id="ftV" inputmode="numeric" data-money autocomplete="off" value="${inp(x.v)}"></label>`:''}
<div class="two" id="ftD"${x.fechou?' hidden':''}><label>Fecha em<input type="date" id="ftF" value="${x.fecha}"></label><label>Vence em<input type="date" id="ftE" value="${x.vence}"></label></div>
<p class="info err"></p>
<div class="acts"><button class="btn" type="submit" id="ftS"${x.fechou?' hidden':''}>Salvar</button>${x.fechou?'<button type="button" class="linkbtn" data-x="datas">Mudar datas</button>':''}<button class="btn alt" type="button" data-x="close">Fechar</button></div>`;
  show('fat');
}
$('finFat').addEventListener('click',e=>{
  const b=e.target.closest('button'),x=b&&b.dataset.x;if(x==='close')closeForm();
  if(x==='certo'){setFat(ft.c,ft.k,{ok:true,real:ft.soma});closeForm();toast('Fatura conferida: '+money(ft.soma)+'.')}
  if(x==='real'){$('ftR').hidden=false;$('ftS').hidden=false;$('ftV').focus();$('ftV').select()}
  if(x==='datas'){$('ftD').hidden=false;$('ftS').hidden=false}
});
$('finFat').addEventListener('submit',e=>{
  e.preventDefault();const f=$('ftF').value,v=$('ftE').value,ch={},{c,k}=ft;
  if(!f||!v)return err('finFat','Preencha as duas datas.');
  if(f<=closeDate(c,addM(k,-1))||f>=closeDate(c,addM(k,1)))return err('finFat','O fechamento precisa ficar entre o da fatura anterior e o da próxima.',$('ftF'));
  if(v<f)return err('finFat','O vencimento precisa ser depois do fechamento.',$('ftE'));
  if(f!==ft.fecha||v!==ft.vence){ch.fecha=f;ch.vence=v}
  if($('ftR')&&!$('ftR').hidden){const n=cents($('ftV').value);if(!(n>=0))return err('finFat','Digite o valor da fatura.',$('ftV'));ch.ok=true;ch.real=n}
  setFat(c,k,ch);closeForm();toast(ch.ok?'Fatura conferida: '+money(ch.real)+'.':'Datas salvas.');
});

// dívida: criar/editar e registrar pagamento
let dv=null,paying=false;
const addPay=(o,v,data)=>save({...o,pays:[...(o.pays||[]),{id:uid(),v,data}]});
function openDiv(o){
  dv=o;paying=false;
  $('finDiv').innerHTML=`<h2>${o?'Editar':'Nova'} dívida</h2>
<label>Valor total<input type="text" class="big" id="dV" inputmode="numeric" data-money placeholder="0,00" autocomplete="off" value="${o?inp(o.v):''}"></label>
<label>Para quem ou do que é<input type="text" id="dD" placeholder="Ex.: empréstimo do banco" autocomplete="off" value="${o?esc(o.desc):''}"></label>
<label>Prazo para pagamento (opcional)<input type="date" id="dP" value="${o?o.prazo:''}"></label>
<p class="info">Sem data, a dívida fica com prazo indefinido.</p>
<p class="info err"></p>
<div class="acts"><button class="btn" type="submit">Salvar</button><button class="btn alt" type="button" data-x="close">Cancelar</button>${o?delBtn('Apagar dívida'):''}</div>`;
  show('div');if(!o)$('dV').focus();
}
function openPay(o){
  dv=o;paying=true;
  $('finDiv').innerHTML=`<h2>Pagamento: ${esc(o.desc)}</h2><p class="info">Falta ${money(falta(o))}. Pode pagar tudo ou só uma parte.</p>
<label>Quanto pagou<input type="text" class="big" id="dV" inputmode="numeric" data-money autocomplete="off" value="${inp(falta(o))}"></label>
<label>Data do pagamento<input type="date" id="dP" max="${today()}" value="${today()}"></label>
<p class="info err"></p>
<div class="acts"><button class="btn" type="submit">Salvar</button><button class="btn alt" type="button" data-x="close">Cancelar</button></div>`;
  show('div');$('dV').focus();$('dV').select();
}
$('finDiv').addEventListener('click',e=>{const b=e.target.closest('button'),x=b&&b.dataset.x;if(x==='close')closeForm();if(x==='del'&&sure(b)){remove(dv.id);closeForm();toast('Dívida apagada.')}});
$('finDiv').addEventListener('submit',e=>{
  e.preventDefault();const v=cents($('dV').value),p=$('dP').value;
  if(!(v>0))return err('finDiv','Digite o valor (ex.: 1.500,00).',$('dV'));
  if(paying){
    if(!p||p>today())return err('finDiv','A data do pagamento não pode ser no futuro.',$('dP'));
    if(v>falta(dv))return err('finDiv','O valor é maior do que falta: '+money(falta(dv))+'.',$('dV'));
    const f=falta(dv)-v;addPay(dv,v,p);closeForm();toast(f?'Pagamento salvo. Falta '+money(f)+'.':'Dívida quitada!');return;
  }
  const desc=$('dD').value.trim();
  if(!desc)return err('finDiv','Escreva para quem ou do que é a dívida.',$('dD'));
  if(dv&&v<pago(dv))return err('finDiv','Você já pagou '+money(pago(dv))+', o total não pode ser menor.',$('dV'));
  save(dv?{...dv,v,desc,prazo:p}:{id:uid(),t:'div',v,desc,prazo:p,pays:[],created:Date.now()});
  tab='dividas';closeForm();toast(dv?'Dívida alterada.':'Dívida adicionada.');
});

// caixinha: criar/editar, guardar, retirar e corrigir saldo
const IDEIAS=['Viajar','Reserva de emergência','Investimentos','Juntar dinheiro'];
let cx=null,mv=null,junto=null;// junto: pessoas escolhidas para a caixinha conjunta
const addMov=(o,m)=>o.shared?save({...m,id:uid(),t:'cxm',cx:o.id,por:BM.me(),shared:true,people:o.people}):save({...o,movs:[...(o.movs||[]),{...m,id:uid()}]});
function drawJunto(){
  const b=$('xJ');if(!b)return;const l=BM.others();b.setAttribute('aria-pressed',!!junto);
  $('xW').innerHTML=junto?`<p class="info" style="margin:8px 0 6px">${l.length>1?'Com quem?':'Com '+esc(l[0].nome.split(' ')[0])+'.'} Todos da caixinha veem, guardam e retiram. O resto das suas finanças continua só seu.</p>${l.length>1?`<div class="chips">${l.map(p=>chip('pes',p.id,p.nome.split(' ')[0],junto.has(p.id))).join('')}</div>`:''}`:'';
}
function openCx(o){
  cx=o;mv=null;junto=null;
  $('finCx').innerHTML=`<h2>${o?'Editar caixinha':'Nova caixinha'}</h2>
${o?'':`<div class="chips">${IDEIAS.map(n=>chip('ideia',n,n,false)).join('')}</div>`}
<label>Nome<input type="text" id="xN" placeholder="Ex.: viajar para a praia" autocomplete="off" value="${o?esc(o.nome):''}"></label>
<label>Quanto quer juntar (opcional)<input type="text" class="big" id="xA" inputmode="numeric" data-money placeholder="0,00" autocomplete="off" value="${o?inp(o.alvo):''}"></label>
<div class="two"><label>Até quando (opcional)<input type="date" id="xP" value="${o&&o.prazo||''}"></label>
${o?'':'<label>Já tem guardado<input type="text" id="xT" inputmode="numeric" data-money placeholder="0,00" autocomplete="off"></label>'}</div>
${!o&&boxOk!==false&&ready!==false&&BM.me()&&BM.others().length?'<div><button type="button" class="tgl" id="xJ" data-x="junto">Caixinha conjunta</button><div id="xW"></div></div>':''}${o&&o.shared?`<p class="info">Conjunta com ${esc(comQuem(o))}. O que mudar aqui muda para todos.</p>`:''}
<p class="info err"></p>
<div class="acts"><button class="btn" type="submit">Salvar</button><button class="btn alt" type="button" data-x="close">Cancelar</button>${o?delBtn(o.shared?'Apagar para todos':'Apagar caixinha'):''}</div>`;
  show('cx');drawJunto();
}
function openMov(o,m){
  cx=o;mv=m;const t=tem(o);
  $('finCx').innerHTML=`<h2>${{g:'Guardar em',r:'Retirar de',a:'Corrigir saldo:'}[m]} ${esc(o.nome)}</h2><p class="info">Tem ${money(t)} guardado.${m==='a'?' Use quando o dinheiro rendeu ou o valor mudou. Não conta como dinheiro guardado no mês.':''}</p>
<label>${{g:'Quanto vai guardar',r:'Quanto vai retirar',a:'Quanto tem de verdade'}[m]}<input type="text" class="big" id="xV" inputmode="numeric" data-money placeholder="0,00" autocomplete="off" value="${m==='a'?inp(t):''}"></label>
<label>Data<input type="date" id="xD" max="${today()}" value="${today()}"></label>
<p class="info err"></p>
<div class="acts"><button class="btn" type="submit">Salvar</button><button class="btn alt" type="button" data-x="close">Cancelar</button></div>`;
  show('cx');$('xV').focus();if(m==='a')$('xV').select();
}
$('finCx').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.ideia){$('xN').value=b.dataset.ideia;b.parentNode.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',x===b))}
  if(b.dataset.x==='junto'){const l=BM.others();junto=junto?null:new Set(l.length===1?[l[0].id]:[]);drawJunto()}
  if(b.dataset.pes){junto.has(b.dataset.pes)?junto.delete(b.dataset.pes):junto.add(b.dataset.pes);drawJunto()}
  if(b.dataset.x==='close')closeForm();
  if(b.dataset.x==='del'&&sure(b)){remove(cx.id);closeForm();toast('Caixinha apagada.')}
});
$('finCx').addEventListener('submit',e=>{
  e.preventDefault();const T=today(),opt=i=>$(i)&&$(i).value.trim()?cents($(i).value):0;
  if(mv){
    const v=cents($('xV').value),D=$('xD').value,t=tem(cx);
    if(!live(cx.id))return err('finCx','Esta caixinha foi apagada pela outra pessoa.');
    if(mv==='a'?!(v>=0):!(v>0))return err('finCx','Digite o valor (ex.: 200,00).',$('xV'));
    if(!D||D>T)return err('finCx','A data não pode ser no futuro.',$('xD'));
    if(mv==='r'&&v>t)return err('finCx','Só tem '+money(t)+' nesta caixinha.',$('xV'));
    const n=mv==='g'?v:mv==='r'?-v:v-t;
    if(n)addMov(cx,{v:n,data:D,...(mv==='a'?{tp:'aj'}:{})});
    closeForm();toast(cx.alvo&&t<cx.alvo&&t+n>=cx.alvo?'Objetivo alcançado: '+cx.nome+'!':cx.nome+' agora tem '+money(t+n)+'.');return;
  }
  const nome=$('xN').value.trim(),alvo=opt('xA'),ini=opt('xT'),prazo=$('xP').value||null;
  if(!nome)return err('finCx','Dê um nome à caixinha.',$('xN'));
  if(!(alvo>=0))return err('finCx','Confira quanto quer juntar.',$('xA'));
  if(!(ini>=0))return err('finCx','Confira quanto já tem guardado.',$('xT'));
  if(prazo&&prazo<T&&!(cx&&cx.prazo===prazo))return err('finCx','O prazo não pode ser uma data que já passou.',$('xP'));
  const ch={nome,alvo:alvo||null,prazo};
  if(junto&&!junto.size)return err('finCx','Escolha com quem é a caixinha.');
  if(cx)save({...live(cx.id)||cx,...ch});
  else{const n={id:uid(),t:'cx',...ch,created:Date.now(),...(junto?{shared:true,people:[BM.me(),...junto]}:{movs:[]})};save(n);if(ini)addMov(n,{v:ini,data:T,tp:'ini'})}
  tab='caixinhas';closeForm();toast(cx?'Caixinha alterada.':'Caixinha criada.');
});

// --- analisar a fatura em PDF (leitor-fatura.js) ---
// fica só na memória: o PDF e o que foi lido somem ao sair; só entra no app o que a pessoa adicionar
let an={est:'vazio',card:null},anVez=0;
const semAcento=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const PISTAS=[['Assinaturas',/netflix|spotify|prime ?video|amazon ?prime|disney|hbo|\bmax\b|youtube|globoplay|deezer|icloud|apple com|google one|microsoft|openai|chatgpt|claude|canva|assinatura|academia|smart ?fit/],['Comida',/ifood|ifd|rappi|restaur|lanch|pizza|burg|mc ?donald|bk\b|padaria|panif|cafe|sorvet|acai|churras|bar\b|sushi|subway/],['Mercado',/mercado(?! ?(livre|pago))|supermerc|atacad|assai|carrefour|hortifru|sacolao|acougue|pao de acucar/],['Transporte',/uber|\b99\b|99 ?(app|pop|taxi)|taxi|posto|combust|gasolin|ipiranga|shell|estaciona|pedagio|sem parar|metro|onibus|passagem/],['Saúde',/farmac|drogar|droga ?raia|drogasil|pague menos|hospital|clinica|laborat|odonto|dentista|medic/],['Contas',/energia|enel|cemig|copel|sabesp|saneamento|internet|telefon|\bvivo\b|\bclaro\b|\btim\b|seguro|iof|anuidade/],['Compras',/amazon|mercado ?livre|mercadolivre|shopee|shein|aliexpress|magalu|magazine|americanas|renner|riachuelo|c a modas|zara|nike|centauro|loja/],['Lazer',/cinema|cinemark|ingresso|steam|playstation|xbox|nintendo|hotel|airbnb|booking|decolar|latam|gol linhas|azul linhas/],['Casa',/leroy|ikea|tok ?stok|moveis|constru|condominio|aluguel/]];
function catDe(desc){
  const n=semAcento(desc),igual=all('tx').concat(all('fix')).filter(o=>o.tipo==='gasto'&&o.desc&&semAcento(o.desc)===n).sort((a,b)=>b.created-a.created)[0];
  if(igual)return igual.cat;const p=PISTAS.find(([,re])=>re.test(n));return p?p[0]:'Outros';
}
// a fatura do app que corresponde ao PDF: pelo mês do vencimento ou, sem ele, a última que fechou
function kDoPdf(c,venc){
  if(venc)for(let n=0;n>-3;n--){const k=addM(venc.slice(0,7),n);if(dueDate(c,k).slice(0,7)===venc.slice(0,7))return k}
  for(let n=1;n>-3;n--){const k=addM(today().slice(0,7),n);if(closeDate(c,k)<=today())return k}
  return today().slice(0,7);
}
function comparar(c,k,r){
  const x=fatura(c,k),livres=x.itens.slice(),certas=[],faltam=[];
  const dias=(a,b)=>Math.abs(new Date(a)-new Date(b))/864e5;
  // primeiro as de data mais próxima, para compras de mesmo valor não trocarem de par
  const pares=[];r.compras.forEach((p,i)=>livres.forEach((a,j)=>{const m=a.o.parc>1&&p.de>1;if(Math.abs(a.v-p.v)<=(m?1:0)&&(p.de>1?a.o.t==='fix'||a.o.parc>1&&a.o.parc===p.de:true))pares.push([dias(a.date,p.data),i,j])}));
  const ui=new Set(),uj=new Set();for(const[d,i,j]of pares.sort((a,b)=>a[0]-b[0]))if(!ui.has(i)&&!uj.has(j)){ui.add(i);uj.add(j);certas.push({p:r.compras[i],a:livres[j]})}
  r.compras.forEach((p,i)=>{if(!ui.has(i))faltam.push({p,i})});
  return{x,certas,faltam,sobram:livres.filter((_,j)=>!uj.has(j))};
}
async function lerPdf(senha){
  const vez=++anVez,buf=an.buf;an={...an,est:'lendo',msg:''};render();
  try{
    const r=LEITOR.analisar(await LEITOR.ler(buf,senha),today());if(vez!==anVez)return;
    if(!r.compras.length)an={...an,est:'erro',buf:null,msg:'Não encontrei compras neste PDF. Pode ser uma foto da fatura ou um formato que ainda não conheço.'};
    else an={...an,est:'pronto',buf:null,r,k:kDoPdf(live(an.card),r.venc),fora:new Set(),cats:r.compras.map(p=>catDe(p.desc))};
  }catch(e){
    if(vez!==anVez)return;
    if(e&&e.name==='PasswordException')an={...an,est:'senha',msg:senha?'Senha incorreta. Tente de novo.':''};
    else an={...an,est:'erro',buf:null,msg:navigator.onLine===false?'Você está sem internet. Conecte para abrir o leitor de PDF.':'Não consegui abrir este arquivo. Veja se é o PDF da fatura.'};
  }
  render();if(an.est==='senha'&&$('anSenha'))$('anSenha').focus();
}
$('finPdf').addEventListener('change',async e=>{
  const f=e.target.files[0];e.target.value='';if(!f||!live(an.card))return;
  if(f.size>25e6){an={...an,est:'erro',msg:'Este arquivo é grande demais para uma fatura.'};return render()}
  const vez=++anVez,buf=await f.arrayBuffer();if(vez!==anVez)return;an={est:'lendo',card:an.card,buf};lerPdf();
});
function analisar(){
  const l=cards();if(!l.length)return'<p class="empty">Cadastre um cartão primeiro. Toque no + e escolha Cartão.</p>';
  if(!l.some(c=>c.id===an.card))an={est:'vazio',card:l.length===1?l[0].id:null};
  const c=live(an.card),chips=l.length>1||!c?`<h2>De qual cartão?</h2><div class="chips anc">${l.map(x=>`<button type="button" data-f="ancard" data-id="${x.id}" aria-pressed="${x.id===an.card}">${esc(x.nome)}</button>`).join('')}</div>`:`<h2>Fatura do ${esc(c.nome)}</h2>`;
  const pdf=t=>`<button type="button" class="btn${an.est==='pronto'?' alt':''}" data-f="anpdf"${c?'':' disabled'}>${t}</button>`;
  if(an.est==='lendo')return chips+'<p class="fnote">Lendo a fatura…</p>';
  if(an.est==='senha')return chips+`<p class="fnote">Este PDF tem senha. Muitos bancos usam os primeiros números do CPF.</p><div class="ansenha"><input type="password" id="anSenha" autocomplete="off" placeholder="Senha do PDF" aria-label="Senha do PDF"><button type="button" class="btn" data-f="ansenha">Abrir</button></div>${an.msg?`<p class="fnote neg">${an.msg}</p>`:''}<p class="fnote">A senha não fica guardada.</p>`;
  if(an.est!=='pronto')return chips+(an.msg?`<p class="fnote neg">${an.msg}</p>`:'')+`<div class="acts" style="margin-top:14px">${pdf('Escolher PDF da fatura')}</div><p class="fnote">O app lê as compras e compara com o que você lançou. O PDF é lido aqui no aparelho: não é enviado nem guardado.</p>`;
  const r=an.r,{x,certas,faltam,sobram}=comparar(c,an.k,r),soma=r.soma,tot=r.total!=null?r.total:soma,dif=tot-x.soma,sel=faltam.filter(f=>!an.fora.has(f.i));
  const cat={};r.compras.forEach((p,i)=>{const ct=certas.find(z=>z.p===p),k=ct?ct.a.o.cat:an.cats[i];cat[k]=(cat[k]||0)+p.v});
  const cats=Object.entries(cat).sort((a,b)=>b[1]-a[1]),max=Math.max(1,...cats.map(z=>z[1]));
  const plin=p=>`${dm(p.data)}${p.de>1?` · parcela ${p.n}/${p.de}`:''}`;
  const conf=x.ok&&x.v===tot;
  return chips+`<div class="anmes"><button type="button" data-f="ank" data-n="-1" aria-label="Fatura anterior">‹</button><b>Vence ${dm(x.vence)}/${x.vence.slice(0,4)}</b><button type="button" data-f="ank" data-n="1" aria-label="Próxima fatura">›</button></div>
<div class="frow"><span>${r.total!=null?'Total no PDF':'Soma das compras do PDF'}</span><b>${money(tot)}</b></div>
<div class="frow"><span>Lançado no app</span><b>${money(x.soma)}</b></div>
<div class="frow"><span>${dif?'Diferença':'Bateu certinho'}</span><b class="${dif?'neg':'posi'}">${money(dif)}</b></div>
${r.total!=null&&r.total!==soma?`<p class="fnote">As compras que consegui ler somam ${money(soma)}. ${soma<r.total?'Pode ter juros, saldo anterior ou alguma compra que não reconheci.':'Pode ter alguma linha a mais.'} Confira com o PDF.</p>`:''}
${faltam.length?`<h2>Na fatura, mas não no app (${faltam.length})</h2>${faltam.map(({p,i})=>`<div class="frow"><input type="checkbox" class="ck" data-f="ansel" data-i="${i}" ${an.fora.has(i)?'':'checked'} aria-label="Adicionar ${esc(p.desc)}"><span>${esc(p.desc)}<small>${plin(p)}</small><select data-f="ancat" data-i="${i}" aria-label="Categoria de ${esc(p.desc)}">${CATS.gasto.map(k=>`<option${an.cats[i]===k?' selected':''}>${k}</option>`).join('')}</select></span><b>${money(p.v)}</b></div>`).join('')}<div class="acts" style="margin:12px 0"><button type="button" class="btn" data-f="anadd"${sel.length?'':' disabled'}>${sel.length?`Adicionar ${sel.length} · ${money(sel.reduce((a,f)=>a+f.p.v,0))}`:'Escolha o que adicionar'}</button></div>`:'<p class="fnote">Todas as compras lidas já estão no app.</p>'}
${sobram.length?`<h2>No app, mas não na fatura (${sobram.length})</h2><p class="fnote">Pode ter ido para outra fatura ou estar com o valor diferente. Toque para corrigir.</p>${sobram.map(i=>txRow(i.o,i.v,i.date,i.m,i.label==='fixo'?'':i.label&&'parcela '+i.label,true)).join('')}`:''}
${certas.length?`<details class="ancert"><summary>Certas nos dois lados (${certas.length})</summary>${certas.map(({p,a})=>`<div class="frow"><span>${esc(nameOf(a.o))}<small>${plin(p)} · ${esc(p.desc)}</small></span><b>${money(p.v)}</b></div>`).join('')}</details>`:''}
${r.estornos.length?`<h2>Estornos e créditos</h2>${r.estornos.map(p=>`<div class="frow"><span>${esc(p.desc)}<small>${plin(p)}</small></span><b>${money(-p.v)}</b></div>`).join('')}`:''}
<h2>Onde mais gastou nesta fatura</h2>${cats.map(([k,v])=>`<div class="cat"><div><span>${esc(k)}</span><b>${money(v)}</b></div><div class="bar"><i style="width:${v/max*100}%"></i></div></div>`).join('')}
<div class="acts" style="margin-top:18px">${conf?'<p class="fnote posi">Fatura conferida.</p>':`<button type="button" class="btn" data-f="anok">Usar ${money(tot)} como valor da fatura</button>`}${pdf('Outro PDF')}</div>`;
}
function anAdd(){
  const c=live(an.card),{faltam}=comparar(c,an.k,an.r),l=faltam.filter(f=>!an.fora.has(f.i));let t=Date.now();if(!l.length)return;
  // fk prende a compra na fatura do PDF, mesmo que a data caia em outro ciclo; parcela 2/3 começa na fatura anterior
  for(const{p,i}of l)save({id:uid(),t:'tx',tipo:'gasto',v:p.v*p.de,desc:p.desc,cat:an.cats[i],created:t++,pag:'credito',card:c.id,data:p.data,parc:p.de,ag:false,fk:addM(an.k,1-p.n)});
  render();toast(l.length===1?'1 compra adicionada.':l.length+' compras adicionadas.');
}

// --- guardar e sincronizar (mesma regra das metas: vale a versão mais nova) ---
function saveLocal(){if(key){setJ(key,it);setJ(key+'-pend',[...pend])}}
function put(o){o.upd=Date.now();it[o.id]=o;pend.add(o.id);saveLocal();clearTimeout(timer);timer=setTimeout(flush,400)}
const save=o=>put(o),remove=id=>{const o=it[id];put({id,deleted:true,...(o&&o.shared?{shared:true,people:o.people,...(o.cx?{cx:o.cx}:{})}:{})})};
let boxOk=null;// falso enquanto o banco não tiver as caixinhas conjuntas
const sendable=()=>[...pend].filter(id=>it[id]&&(!it[id].shared||boxOk!==false));
async function flush(){
  if(!code||flushing||ready===false)return;
  // a caixinha vai antes dos movimentos dela
  const me=code,itens=sendable().map(id=>({id,dados:it[id]})).sort((a,b)=>!!a.dados.cx-!!b.dados.cx).slice(0,200);if(!itens.length)return;
  const own=itens.filter(i=>!i.dados.shared),sh=itens.filter(i=>i.dados.shared).map(i=>({...i,pessoas:i.dados.people||[]}));
  const done=l=>{if(code!==me)return;for(const i of l)if(it[i.id]&&it[i.id].upd===i.u)pend.delete(i.id);saveLocal()},mark=l=>l.map(i=>({id:i.id,u:i.dados.upd}));
  const mo=mark(own),ms=mark(sh);flushing=true;let ok=false;
  try{
    if(own.length){await rpc('financas_salvar',{p_codigo:me,p_itens:own});done(mo)}
    if(sh.length){try{await rpc('financas_conjuntas_salvar',{p_codigo:me,p_itens:sh});done(ms)}catch(e){if(e.status===404)boxOk=false;else throw e}}
    ok=true;
  }catch(e){if(e.status===404)ready=false}
  finally{flushing=false}
  if(ok&&sendable().length){clearTimeout(timer);timer=setTimeout(flush,400)}
}
async function pull(){
  if(!code)return;const me=code;
  try{
    const rows=await rpc('financas_listar',{p_codigo:me})||[];let sh=null;
    try{sh=await rpc('financas_conjuntas_listar',{p_codigo:me})||[]}catch(e){if(e.status!==404)throw e}
    if(code!==me)return;
    ready=true;boxOk=!!sh;const seen=new Set();
    for(const r of rows.concat((sh||[]).map(r=>({id:r.id,dados:{...r.dados,shared:true}})))){const d=r&&r.dados;if(!d||typeof d!=='object')continue;seen.add(r.id);const l=it[r.id];if(!l||(d.upd||0)>(l.upd||0))it[r.id]={...d,id:r.id}}
    for(const id of Object.keys(it))if(!seen.has(id)&&(!it[id].shared||boxOk))pend.add(id);
    saveLocal();flush();
  }catch(e){if(code!==me)return;if(e.status===404)ready=false}
  if(!form)render();
}
function part(p){
  const fin=p==='fin';document.body.classList.toggle('fin',fin);setJ('bm-parte',p);
  $('appNav').querySelectorAll('button').forEach(b=>b.setAttribute('aria-current',b.dataset.p===p));
  document.querySelector('meta[name=theme-color]').content=fin?'#69db7c':'#ffd43b';
}
$('appNav').addEventListener('click',e=>{const b=e.target.closest('[data-p]');if(!b)return;part(b.dataset.p);scrollTo(0,0);if(b.dataset.p==='fin'){render();pull()}});
window.FIN={
  start(c){anVez++;an={est:'vazio',card:null};code=c;key='bm-'+c+'-fin';it=getJ(key,{})||{};pend=new Set(getJ(key+'-pend',[]));ready=null;boxOk=null;mes=today().slice(0,7);tab='resumo';open=new Set();render();pull()},
  stop(){anVez++;an={est:'vazio',card:null};code=null;key=null;it={};pend=new Set();menu(false);back=false;show(null);$('finBody').innerHTML='';part('metas')},
  pull,pending:()=>pend.size,
  _test:{keyOf,fatura,comparar,month,closeDate,dueDate,items:()=>it}
};
part(getJ('bm-parte','metas')==='fin'?'fin':'metas');
if(BM.session())FIN.start(BM.session());
let day=today();
setInterval(()=>{if(document.visibilityState!=='visible')return;if(today()!==day){if(mes===day.slice(0,7))mes=today().slice(0,7);day=today();if(!form)render()}if(document.body.classList.contains('fin'))pull()},30000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')pull()});
addEventListener('online',pull);
})();
