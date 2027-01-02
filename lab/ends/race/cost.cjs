// Time of the write itself, the sign-in id beside whoami's, and that Node starts no program for it.
const cp=require('child_process'),s=cp.spawn;let started=0;cp.spawn=(...a)=>(started++,s(...a))
const m=require(process.argv[2]),fs=require('fs'),os=require('os'),d=fs.mkdtempSync(require('path').join(os.tmpdir(),'cost-')),t=[]
for(let i=0;i<40;i++){const a=process.hrtime.bigint(),r=m.startBunDaemonRun(d,{launchNonce:'n'+i,pid:process.pid,startedAtMs:1,socketPath:'s',tokenPath:'t',bootId:'b'},'node');t.push(Number(process.hrtime.bigint()-a)/1e6);if(i===0)var run=JSON.parse(fs.readFileSync(d+'/node-daemon-run-n0.json','utf8'));r.end()}
console.log('WRITE ms first',t[0].toFixed(2),'median',t.slice(1).sort((a,b)=>a-b)[19].toFixed(2),'max',Math.max(...t.slice(1)).toFixed(2),'programs started',started)
if(process.platform==='win32'){const w=/S-1-5-5-\d+-\d+/.exec(cp.execFileSync(process.env.SystemRoot+'/System32/whoami.exe',['/logonid'],{encoding:'utf8'}))?.[0];console.log(w&&w===run.windowsLogonId?'ok   sign-in id is the one whoami gives':'FAIL sign-in id',run.windowsLogonId?.length,w?.length)}
