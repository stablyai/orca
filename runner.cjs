const fs=require('fs'),path=require('path'),cp=require('child_process')
const win=process.platform==='win32', linux=process.platform==='linux'
const d=fs.mkdtempSync(path.join(require('os').tmpdir(),'runs-'))
const env={...process.env,ORCA_BACKGROUND_LAUNCH:'1',ORCA_E2E_SCHEDULE_RUN:'1',ORCA_E2E_HEADLESS:'1',ORCA_E2E_HOME_DIR:require('os').homedir(),ORCA_E2E_USER_DATA_DIR:d,ORCA_DISABLE_MACOS_LOGIN_SHELL:'1',CLAUDE_CONFIG_DIR:path.join(d,'claude'),CODEX_HOME:path.join(d,'codex')}
for(const k of ['XDG_CONFIG_HOME','XDG_STATE_HOME','XDG_DATA_HOME','XDG_CACHE_HOME',...(win?['APPDATA','LOCALAPPDATA']:[])]){env[k]=path.join(d,k);fs.mkdirSync(env[k])}
const args=['--password-store=basic','--use-mock-keychain','--disable-gpu','--disable-background-networking','--no-first-run','--user-data-dir='+d,...(linux?['--no-sandbox']:[]),'.']
const binary=require('electron')
const x=cp.spawnSync(binary,args,{env,timeout:300000,encoding:'utf8',windowsHide:true})
const file=path.join(d,'result.txt')
const output=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'No fixture output'
console.log(output)
if(x.status!==0||!output.includes('PASS all')){
console.log('exit',x.status,x.signal, String(x.stderr+x.stdout).match(/ERR_[A-Z_]+|MODULE_NOT_FOUND|TypeError|ReferenceError|AssertionError|SyntaxError|RangeError|not installed|not found|ENOENT|not defined|Cannot find module|Preflight failed|not available|Refusing to start E2E/g)?.slice(0,10));process.exit(1)}
