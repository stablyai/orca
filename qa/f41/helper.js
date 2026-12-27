// in the distro: prints each new began mark; freezes a pid on request; ends with its stdin
const fs=require('fs'),os=require('os'),path=require('path'),d=path.join(os.homedir(),'.orca-wsl/guest-helpers'),seen=new Set()
const look=()=>{for(const f of fs.readdirSync(d))if(f.endsWith('.began')&&!seen.has(f)){seen.add(f);console.log('BEGAN '+f+' '+Date.now())}}
look();fs.watch(d,(_,f)=>{if(f&&f.endsWith('.began'))look()});setInterval(look,200)
require('readline').createInterface({input:process.stdin}).on('line',l=>{const [w,p,ms]=l.split(' ');if(w!=='freeze')return
 try{process.kill(+p,'SIGSTOP');console.log('FROZEN '+p+' '+Date.now())}catch(e){return console.log('NOFREEZE '+p+' '+e.code)}
 setTimeout(()=>{try{process.kill(+p,'SIGCONT');console.log('RESUMED '+p)}catch(e){console.log('GONE '+p)}},+ms)}).on('close',()=>process.exit(0))
console.log('READY')
