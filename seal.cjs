const fs=require('fs'),path=require('path'),cp=require('child_process'),{safeStorage}=require('electron')
const log=line=>fs.appendFileSync(path.join(process.env.ORCA_E2E_USER_DATA_DIR,'result.txt'),line+'\n')
let credentials=0,agents=0,modules=0,shells=0
function block(){credentials++;log('BLOCK credential or external command');throw Error('blocked')}
for(const key of ['encryptString','decryptString','encryptStringAsync','decryptStringAsync'])if(typeof safeStorage[key]==='function')Object.defineProperty(safeStorage,key,{value:block})
const dlopen=process.dlopen
process.dlopen=function(m,p,...a){if(/windows[-_]security/i.test(p)){modules++;log('BLOCK Windows security addon load');throw Error('blocked addon')}
if(/security|keychain|keyring|keytar|credential/i.test(p))return block();return dlopen.call(this,m,p,...a)}
for(const name of ['spawn','execFile','execFileSync','spawnSync','exec','execSync','fork']){
 const fn=cp[name]
 cp[name]=function(cmd,args,...rest){
 if(cmd===process.execPath&&args?.[0]===path.join(process.cwd(),'standin.cjs')){agents++;return fn.call(cp,cmd,args,...rest)}
 const command=[cmd,...(Array.isArray(args)?args:[])].join(' ')
 if(/security|credential|keyring|cmdkey|secret-tool|claude|codex|agy|antigravity/i.test(command))return block()
 if(/powershell|pwsh/i.test(command)){shells++;log('BLOCK shell launch');throw Error('blocked shell')}
 return fn.apply(cp,arguments)
 }
}
require('module').syncBuiltinESMExports()
globalThis.runScheduledReplay=async()=>{
 try{
 await require('./replay.cjs').replay(log)
 log('Counters credential='+credentials+' agent='+agents+' blockedAddonLoads='+modules+' blockedShells='+shells)
 if(credentials!==0||agents!==12)throw Error('unexpected calls')
 log('PASS all')
 }catch(e){log('FAIL '+e.name+' '+String(e.code||'')+' '+(String(e.stack).match(/replay.cjs:\d+:\d+/g)||[]).slice(0,5));throw e}
}
log('Sealed')
