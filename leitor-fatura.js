// Lê o PDF da fatura no próprio aparelho (nada é enviado nem guardado) e separa compras, total e vencimento.
// Usa o pdf.js (Mozilla, licença Apache 2.0) da pasta pdfjs, carregado só quando a análise é usada.
window.LEITOR=(()=>{
const MESES=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const MES='jan(?:eiro)?|fev(?:ereiro)?|mar(?:ço)?|abr(?:il)?|mai(?:o)?|jun(?:ho)?|jul(?:ho)?|ago(?:sto)?|set(?:embro)?|out(?:ubro)?|nov(?:embro)?|dez(?:embro)?';
const DATA=new RegExp(`(^|\\s)(?:(\\d{2})\\/(\\d{2})(?:\\/(20\\d{2}|\\d{2}))?|(\\d{1,2})\\s*(?:de\\s+)?(${MES})\\.?(?:\\s*(?:de\\s+)?(20\\d{2}))?)(?=\\s|$)`,'i');
const VALOR=/([-−–+]\s*)?(R\$\s*)?([-−–]\s*)?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})(?!\d)(\s?[-−–]|\s?[DC](?![A-Za-zÀ-ú0-9]))?/;
const FORA=/^(total|subtotal|saldo|limite|vencimento|valor|m[ií]nimo|pagamento|pagto|pgto|fatura|fechamento|previs|pr[oó]xim|(?:a|até)\s+\d)/i;
const pad=n=>String(n).padStart(2,'0');

function acharData(s){
  const m=DATA.exec(s);if(!m)return null;
  const dia=+(m[2]||m[5]),mes=m[3]?+m[3]:MESES.indexOf(m[6].slice(0,3).toLowerCase())+1,a=m[4]||m[7];
  if(dia<1||dia>31||mes<1||mes>12){const r=acharData(s.slice(m.index+m[0].length));return r&&{...r,i:r.i+m.index+m[0].length,f:r.f+m.index+m[0].length}}
  return{dia,mes,ano:a?(a.length===2?2000+ +a:+a):null,i:m.index,f:m.index+m[0].length};
}
// primeiro valor em reais (pula valores em dólar ou euro)
function acharValor(s){
  let base=0;
  for(;;){
    const m=VALOR.exec(s.slice(base));if(!m)return null;
    const i=base+m.index,f=i+m[0].length;
    if(/(US\$|USD|EUR|€)\s*$/i.test(s.slice(0,i))){base=f;continue}
    const c=+m[4].replace(/\./g,'')*100+ +m[5],cola=x=>x&&(/−/.test(x)||(/[-–]/.test(x)&&!/\s/.test(x)));
    return{v:c,neg:!!(cola(m[1])||cola(m[3])||/\+/.test(m[1]||'')||/[-−–C]/.test(m[6]||'')),i,f};
  }
}
function parcela(d){
  let a=/parc(?:ela)?\.?\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})(?!\d)/i.exec(d);
  if(!a){const l=[...d.matchAll(/(?:^|\s|\()(\d{1,2})\/(\d{1,2})(?=\s|\)|$)/g)];a=l[l.length-1]}
  if(!a||+a[1]<1||+a[2]<2||+a[1]>+a[2]||+a[2]>72)return null;
  return{n:+a[1],de:+a[2],txt:a[0]};
}
const limpa=d=>d.replace(/(?:[•*·.]{2,}|final)\s*\d{4}/gi,' ').replace(/R\$\s*$/,'').replace(/\s+/g,' ').replace(/^[\s\-–−|•*]+|[\s\-–−|•*(]+$/g,'');

// linhas de texto -> {compras:[{data,desc,v,n,de}], estornos, total, venc}
function analisar(linhas,hoje){
  const perto=(re,achar)=>{// rótulo e, na mesma linha ou nas duas seguintes, o dado procurado
    for(let i=0;i<linhas.length;i++){
      const m=re.exec(linhas[i]);if(!m)continue;
      const r=achar(linhas[i].slice(m.index+m[0].length))||achar(linhas[i+1]||'')||achar(linhas[i+2]||'');if(r)return r;
    }
    return null;
  };
  let venc=null;
  const dv=perto(/vencimento/i,s=>{const d=acharData(s);return d&&(d.ano||d.dia)?d:null});
  if(dv){let y=dv.ano;if(!y){y=+hoje.slice(0,4);const t=`${y}-${pad(dv.mes)}-${pad(dv.dia)}`;const dif=(new Date(t)-new Date(hoje))/864e5;if(dif<-180)y++;if(dif>180)y--}venc=`${y}-${pad(dv.mes)}-${pad(dv.dia)}`}
  let total=null;
  for(const re of [/total\s+(?:desta|da\s+sua|da|dessa|de\s+sua)\s+fatura/i,/total\s+a\s+pagar/i,/valor\s+(?:total\s+)?(?:da|desta)\s+(?:sua\s+)?fatura/i,/fatura[^\d]{0,40}no\s+valor\s+de/i,/valor\s+total/i,/pagamento\s+total/i]){
    const r=perto(re,s=>{const v=acharValor(s);return v&&v.v>0&&!v.neg?v:null});if(r){total=r.v;break}
  }
  const ref=venc||hoje;
  const varrer=pular=>{
    const compras=[],estornos=[];let futuro=false;
    for(const l of linhas){
      if(/pr[oó]xim[ao]s?\s+faturas?|parcelas?\s+futuras?/i.test(l)&&!acharData(l))futuro=true;
      else if(/^\s*(lan[çc]amentos|transa[çc][õo]es|compras|despesas|hist[óo]rico)/i.test(l))futuro=false;
      if(pular&&futuro)continue;
      let s=l;
      for(;;){
        let d=acharData(s);if(!d)break;
        const resto=s.slice(d.f),v=acharValor(resto);if(!v)break;
        let desc=resto.slice(0,v.i);s=resto.slice(v.f);
        const d2=acharData(desc);if(d2&&!desc.slice(0,d2.i).trim()&&/[A-Za-zÀ-ú]{2}/.test(desc.slice(d2.f))){desc=desc.slice(d2.f);d=d2}// duas datas seguidas: vale a que está junto do nome
        const p=parcela(desc);if(p)desc=desc.replace(p.txt,' ').replace(/[-–(]\s*\)?\s*$/,'');
        desc=limpa(desc);
        if(!v.v||!/[A-Za-zÀ-ú]{2}/.test(desc)||FORA.test(desc))continue;
        let y=d.ano||+ref.slice(0,4);if(!d.ano&&`${y}-${pad(d.mes)}-${pad(d.dia)}`>ref)y--;
        const o={data:`${y}-${pad(d.mes)}-${pad(Math.min(d.dia,new Date(y,d.mes,0).getDate()))}`,desc:desc.slice(0,60),v:v.v,n:p?p.n:1,de:p?p.de:1};
        (v.neg||/estorno|cancelamento|reembolso/i.test(desc)?estornos:compras).push(o);
      }
    }
    const soma=compras.reduce((a,x)=>a+x.v,0)-estornos.reduce((a,x)=>a+x.v,0);
    return{compras,estornos,soma};
  };
  // com e sem a lista de "próximas faturas": fica a que chega mais perto do total
  const a=varrer(true),b=varrer(false),dist=x=>total==null?0:Math.abs(x.soma-total);
  return{...(!a.compras.length||dist(b)<dist(a)?b:a),total,venc};
}

// itens soltos da página -> linhas, da esquerda para a direita e de cima para baixo
function montarLinhas(itens){
  const l=[];
  for(const t of itens.filter(t=>t.str&&t.str.trim()).map(t=>({s:t.str,x:t.transform[4],y:t.transform[5],w:t.width,h:Math.abs(t.transform[3])||t.height||8})).sort((a,b)=>b.y-a.y||a.x-b.x)){
    const u=l[l.length-1];if(u&&Math.abs(u.y-t.y)<=Math.max(2,Math.min(u.h,t.h)*.35))u.t.push(t);else l.push({y:t.y,h:t.h,t:[t]});
  }
  return l.map(u=>{let r='',fim=null;for(const t of u.t.sort((a,b)=>a.x-b.x)){if(fim!=null&&t.x-fim>t.h*.18)r+=' ';r+=t.s;fim=t.x+t.w}return r.replace(/\s+/g,' ').trim()});
}
let lib=null;
async function ler(buf,senha){
  if(!lib){const m=await import(new URL('pdfjs/pdf.min.mjs',document.baseURI).href);m.GlobalWorkerOptions.workerSrc=new URL('pdfjs/pdf.worker.min.mjs',document.baseURI).href;lib=m}
  const tarefa=lib.getDocument({data:new Uint8Array(buf.slice(0)),password:senha||undefined,isEvalSupported:false});
  try{
    const doc=await tarefa.promise,linhas=[];
    for(let p=1;p<=Math.min(doc.numPages,40);p++){const pg=await doc.getPage(p),c=await pg.getTextContent();linhas.push(...montarLinhas(c.items))}
    return linhas;
  }finally{tarefa.destroy()}
}
return{ler,analisar};
})();
