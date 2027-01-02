const m=require(process.argv[2]),[,,,dir,wait,mode]=process.argv
process.on('unhandledRejection',e=>{console.log('UNHANDLED',e);process.exit(9)})
const r=m.startBunDaemonRun(dir,{launchNonce:'n'+process.pid,pid:process.pid,startedAtMs:1,socketPath:'s',tokenPath:'t',bootId:'b'},'node')
const stop=()=>{r.end();process.exit(0)}
if(mode==='fail')setTimeout(()=>process.exit(0),30)
else{const end=process.hrtime.bigint()+BigInt(Math.round(wait*1000));const spin=()=>process.hrtime.bigint()>=end?stop():setImmediate(spin);spin()}
