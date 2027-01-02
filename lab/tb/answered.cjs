const fs=require("fs"),z=require("zlib");const D=process.argv[2];const a=JSON.parse(fs.readFileSync(D+"/rows.json"));
const iso=t=>new Date(t).toISOString().slice(11,23);
for(const v of a){if(/whole/.test(v.name)||!v.stream)continue;const f=`${D}/bytes/${v.name}-${v.rep}-${v.from}-${v.to}.json.gz`;const r=JSON.parse(z.gunzipSync(fs.readFileSync(f)));
const ex=v.log.map(l=>{try{return JSON.parse(l)}catch{return{}}}).find(l=>l.event=="handover-exported");const s0=Date.parse(ex.ts);const stop=s0+(+v.steps.find(s=>/lab:/.test(s))?.split(" ")[0]-15);// export is logged ~15ms after step 0
const base=Math.min(...r.map(x=>x[2])), map=v.to.includes("")?{}:{};
const ans=(id,word)=>{let t="";for(const x of r.filter(x=>x[2]===id&&x[0]>s0)){t+=Buffer.from(x[3],"base64").toString("latin1");if(word.test(t))return Math.max(0,Math.round(x[0]-stop))}return null};
const b=ans(3,/said-b/),c=ans(4,/said-c/),sz=ans(3,/mode con/);
console.log(v.name,v.rep,v.from,"stop",iso(stop),"b typed+shown",b,"c",c,"size typed",sz,"| script's figure",v.firstLookAfter,"ends",iso(stop+v.firstLookAfter))}
