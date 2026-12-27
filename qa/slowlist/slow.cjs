// first line of the main bundle and of its process worker: holds the thread that starts a matching program, as Windows does
const cp=require('child_process'),fs=require('fs'),wt=require('worker_threads'),D=process.env.QA_SLOW_DIR
if(D&&!globalThis.__qaSlow){globalThis.__qaSlow=true
 const done=(r)=>{try{return fs.readFileSync(D+'/starts.log','utf8').split('\n').filter(l=>l.includes('"rule":'+JSON.stringify(r.match))).length}catch{return 0}}
 const P=cp.ChildProcess.prototype,own=P.spawn
 P.spawn=function(o){const line=[o&&o.file,...(o&&o.args||[]).slice(1)].join(' ');const wsl=/wsl\.exe/i.test(line)||/QA-HOLD/.test(line);if(!wsl)return own.call(this,o)
  let ms=0,fail=false,rule='';try{for(const r of JSON.parse(fs.readFileSync(D+'/slow.json','utf8')))if(new RegExp(r.match).test(line)&&!(r.n&&done(r)>=r.n)){ms=r.ms||0;fail=!!r.fail;rule=r.match;break}}catch{}
  const t=Date.now();while(Date.now()-t<ms);if(fail)o.args=[o.args[0],'--qa-no-such-option'];const r=own.call(this,o)
  try{fs.appendFileSync(D+'/starts.log',JSON.stringify({at:t,held:ms,fail,rule,took:Date.now()-t,thread:wt.isMainThread?'main':'worker '+wt.threadId,process:process.type||'node',line:line.replace(/^.*?(wsl\.exe|cmd\.exe)/i,'$1').slice(0,160),pid:process.pid})+'\n')}catch{}
  return r}}
