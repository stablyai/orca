import {chromium} from 'playwright-core'
import {join,delimiter,resolve,dirname} from 'node:path'
import {mkdirSync,writeFileSync,existsSync,readFileSync,openSync,appendFileSync,rmSync} from 'node:fs'
import {spawn,execFileSync} from 'node:child_process'
import {createServer} from 'node:http'
import {setTimeout as sleep} from 'node:timers/promises'

const win=process.platform==='win32',mac=process.platform==='darwin',P=process.platform
const [,,kind,build]=process.argv
const slowPs=win&&/slow\d+$/.test(kind)
const base=kind.replace(/slow(?=\d+$)/,'').replace(/\d+$/,'')
const root=resolve('isolated',build+'-'+kind),shared=resolve('isolated','shared'),home=join(root,'home'),data=join(root,'data'),bin=join(root,'tools')
for(const d of [shared,home,data,bin,join(home,'.claude'),join(home,'.codex'),join(home,'.config'),join(home,'AppData','Roaming'),join(home,'AppData','Local')])mkdirSync(d,{recursive:true})

let PORT=9500+Math.floor(Math.random()*400);if(PORT>=9595&&PORT<=9605)PORT+=20
const t00=Date.now(),say=(...x)=>console.log(P,build,kind,...x),fail=(...x)=>{say('FAIL',...x);process.exitCode=1},check=(ok,...x)=>ok?say('ok',...x):fail(...x)

const stub=join(shared,'stub.cjs')
writeFileSync(stub,`
const fs=require('node:fs'),{join}=require('node:path'),http=require('node:http')
const [agent,...args]=process.argv.slice(2),q=n=>join(process.env.QA_FOLDER,agent+'.'+n)
if(args.includes('--version')){console.log((agent==='codex'?'codex-cli ':'')+'2.1.300')}
else if(args.includes('status')){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'}))}
else{
const back=(port,path,then)=>{const srv=http.createServer((r,s)=>{if(!r.url.startsWith(path)){s.statusCode=404;return s.end()}s.setHeader('content-type','text/html');s.end('<title>back</title><h1>Signed in</h1>');then()});return new Promise(ok=>srv.listen(port,'localhost',()=>{fs.writeFileSync(q('port'),String(srv.address().port));ok(srv.address().port)}))}
const authorize=(host,cb)=>'https://'+host+'/oauth/authorize?code=true&state=1&redirect_uri='+encodeURIComponent(cb)
fs.appendFileSync(q('starts'),args.join(' ')+'\\n')
if(args.includes('app-server')){
 const rl=require('node:readline').createInterface({input:process.stdin})
 rl.on('close',()=>process.exit(0))
 rl.on('line',async line=>{
 const m=JSON.parse(line)
 if(m.method==='initialize')console.log(JSON.stringify({id:m.id,result:{userAgent:'offline'}}))
 if(m.method==='account/login/start'){
 await back(1455,'/auth/callback',()=>{save();console.log(JSON.stringify({method:'account/login/completed',params:{success:true,loginId:'test'}}))})
 console.log(JSON.stringify({id:m.id,result:{loginId:'test',authUrl:authorize('auth.openai.com','http://localhost:1455/auth/callback')}}))
 }})
}else if(args.includes('login'))back(0,'/callback',()=>{save();setTimeout(()=>process.exit(0),200)}).then(p=>{if(process.env.BROWSER)require('node:child_process').spawnSync(process.env.BROWSER,[authorize('claude.ai','http://localhost:'+p+'/callback')])})
else process.exit(1)
}
function save(){
const home=process.env[agent==='claude'?'CLAUDE_CONFIG_DIR':'CODEX_HOME']
if(!home.includes('isolated'))process.exit(2)
const put=(f,x)=>fs.writeFileSync(join(home,f),JSON.stringify(x)),email=agent+'@example.invalid'
if(agent==='claude'){
put('.credentials.json',{claudeAiOauth:{accessToken:'offline',refreshToken:'offline',expiresAt:Date.now()+3600000,scopes:['user:inference','user:profile'],subscriptionType:'max'}})
put('.claude.json',{oauthAccount:{emailAddress:email,accountUuid:'00000000-0000-4000-8000-7369676e696e',organizationUuid:'00000000-0000-4000-9000-7369676e696e',organizationName:'Fixture'}})
}else{
const account='acct_fixture_added',payload={email,email_verified:true,sub:'fixture',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600,'https://api.openai.com/auth':{chatgpt_account_id:account,chatgpt_plan_type:'plus',chatgpt_user_id:'fixture'}}
const jwt='e30.'+Buffer.from(JSON.stringify(payload)).toString('base64url')+'.synthetic'
put('auth.json',{auth_mode:'chatgpt',tokens:{id_token:jwt,access_token:jwt,refresh_token:'fixture',account_id:account},last_refresh:new Date().toISOString()})
}}`)

const exe=win?'.exe':''
const program=a=>{const p=join(shared,a+exe);if(existsSync(p))return p
 if(win){const src=join(shared,a+'.cs');writeFileSync(src,`using System;using System.Diagnostics;class Offline{static int Main(string[] args){var s=new ProcessStartInfo(@"${process.execPath}","\\"${stub.replaceAll('\\','/')}\\" ${a} "+string.Join(" ",args));s.UseShellExecute=false;using(var p=Process.Start(s)){p.WaitForExit();return p.ExitCode;}}}`);execFileSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',['/nologo','/out:'+p,src])}
 else writeFileSync(p,'#!/bin/sh\nexec "'+process.execPath+'" "'+stub+'" '+a+' "$@"\n',{mode:0o755})
 return p}
for(const a of ['claude','codex'])program(a)

const posix=a=>`echo "ran $CODEX_NON_INTERACTIVE" >> "$QA_FOLDER/installer.ran"
echo "Setting up ${a==='claude'?'Claude Code':'Codex CLI'}..."
if [ -f "$QA_FOLDER/installer.fail" ]; then echo "curl: (6) Could not resolve host: ${a==='claude'?'claude.ai':'chatgpt.com'}" >&2; exit 1; fi
while [ ! -f "$QA_FOLDER/installer.go" ]; do echo x >> "$QA_FOLDER/installer.alive"; sleep 0.3; done
mkdir -p "$HOME/.local/bin"; cp "${shared}/${a}" "$HOME/.local/bin/${a}"; echo installed
`
const ps=a=>`Add-Content -LiteralPath "$env:QA_FOLDER\\installer.ran" -Value ("ran "+$env:CODEX_NON_INTERACTIVE)
Write-Host 'Setting up ${a==='claude'?'Claude Code':'Codex CLI'}...'
if (Test-Path "$env:QA_FOLDER\\installer.fail") { Write-Host 'The remote name could not be resolved'; exit 1 }
while (-not (Test-Path "$env:QA_FOLDER\\installer.go")) { try { Add-Content -LiteralPath "$env:QA_FOLDER\\installer.alive" -Value x } catch {}; Start-Sleep -Milliseconds 300 }
$d="$env:USERPROFILE\\.local\\bin"; New-Item -ItemType Directory -Force $d | Out-Null; Copy-Item '${shared}\\${a}.exe' "$d\\${a}.exe"
$u=[Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path',"$u;$d",'User'); Write-Host installed
`
createServer((q,r)=>{
 const inst=q.url.match(/^\/(claude|codex)-install\.(sh|ps1)$/)
 if(inst)return r.end((inst[2]==='sh'?posix:ps)(inst[1]))
 r.statusCode=404;r.end()
}).listen(9602,'127.0.0.1').unref()

execFileSync(win?'C:\\Program Files\\Git\\usr\\bin\\openssl.exe':'openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(root,'k.pem'),'-out',join(root,'c.pem'),'-days','2','-subj','/CN=claude.ai'],{stdio:'ignore',env:{...process.env,MSYS_NO_PATHCONV:'1'}})
;(await import('node:https')).createServer({key:readFileSync(join(root,'k.pem')),cert:readFileSync(join(root,'c.pem'))},(q,res)=>{const u=new URL(q.url,'https://'+q.headers.host);res.setHeader('content-type','text/html');res.end('<!doctype html><title>authorize</title><a id=approve href="'+u.searchParams.get('redirect_uri')+'?code=ok&state=1">Approve</a>')}).listen(9601,'127.0.0.1').unref()

for(const a of 'agy gh gemini opencode opencode2 kimi cursor-agent copilot grok omp pi hermes amp qwen droid kilo goose auggie codex-other cline wsl'.split(' '))writeFileSync(join(bin,a+(win?'.cmd':'')),win?'@exit /b 1':'#!/bin/sh\nexit 1\n',{mode:0o755})

const env={...process.env,HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData','Roaming'),LOCALAPPDATA:join(home,'AppData','Local'),XDG_CONFIG_HOME:join(home,'.config'),XDG_DATA_HOME:join(home,'.local','share'),XDG_CACHE_HOME:join(home,'.cache'),XDG_STATE_HOME:join(home,'.local','state'),CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:join(home,'.claude'),ORCA_BACKGROUND_LAUNCH:'1',ORCA_DISABLE_MACOS_LOGIN_SHELL:'1',ORCA_E2E_USER_DATA_DIR:data,ORCA_E2E_HOME_DIR:home,QA_FOLDER:root,QA_CREDENTIAL_LOG:join(root,'credential.log'),DO_NOT_TRACK:'1',ORCA_TELEMETRY_DISABLED:'1',DISABLE_AUTOUPDATER:'1',...(slowPs?{QA_SLOW_PS:'1'}:{})}
for(const k of Object.keys(env))if(k.toLowerCase()==='path'||/^(GITHUB_|ACTIONS_|ANTHROPIC_|OPENAI_|GOOGLE_|GEMINI_)/.test(k))delete env[k]
env.PATH=bin+delimiter+(win?process.env.SystemRoot+'\\System32;'+process.env.SystemRoot+';'+process.env.SystemRoot+'\\System32\\WindowsPowerShell\\v1.0;C:\\Program Files\\Git\\cmd':'/usr/bin:/bin:/usr/sbin:/sbin')
if(!win){env.SHELL=mac?'/bin/zsh':'/bin/bash';env.ZDOTDIR=home;writeFileSync(join(home,mac?'.zshrc':'.bash_profile'),'export PATH="'+env.PATH+'"\n')}
env.QA_SAVE_MS=kind==='codexcli3'?'300':''

const reg=v=>execFileSync('powershell.exe',['-NoProfile','-Command',"[Environment]::SetEnvironmentVariable('Path',$env:QA_PATH,'User')"],{env:{...process.env,QA_PATH:v}})
const oldPath=win?execFileSync('powershell.exe',['-NoProfile','-Command',"[Environment]::GetEnvironmentVariable('Path','User')"],{encoding:'utf8'}).trim():''
if(win)reg(bin)

const psProfiles=[]
if(slowPs){
 const snippet=`if ($env:QA_SLOW_PS -and $env:QA_FOLDER) { Add-Content -LiteralPath "$env:QA_FOLDER\\ps-profile-slept" -Value "slept"; Start-Sleep -Seconds 8 }\r\n`
 const candidates=new Set([
  join(home,'Documents','WindowsPowerShell','profile.ps1'),
  join(home,'Documents','PowerShell','profile.ps1')
 ])
 for(const sh of ['powershell.exe','pwsh.exe']){
  try{
   const p=execFileSync(sh,['-NoProfile','-Command','$PROFILE.CurrentUserAllHosts'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
   if(p)candidates.add(p)
  }catch{}
 }
 for(const p of candidates){
  mkdirSync(dirname(p),{recursive:true})
  const prev=existsSync(p)?readFileSync(p,'utf8'):null
  writeFileSync(p,snippet)
  psProfiles.push({p,prev})
 }
}

const repos=[]
if(base==='refreshcli'){
 const repoDir=join(root,'repo-a')
 mkdirSync(repoDir,{recursive:true})
 execFileSync('git',['init'],{cwd:repoDir,stdio:'ignore'})
 execFileSync('git',['config','user.email','fixture@example.invalid'],{cwd:repoDir,stdio:'ignore'})
 execFileSync('git',['config','user.name','Fixture'],{cwd:repoDir,stdio:'ignore'})
 writeFileSync(join(repoDir,'README.md'),'fixture\n')
 execFileSync('git',['add','README.md'],{cwd:repoDir,stdio:'ignore'})
 execFileSync('git',['commit','-m','init'],{cwd:repoDir,stdio:'ignore'})
 repos.push({id:'repo-a',path:repoDir,displayName:'repo-a',badgeColor:'#3b82f6',addedAt:Date.now()-10000})
}

const settings={machineName:'Fixture',workspaceDir:join(root,'projects'),automaticUpdateMode:'off',automaticUpdates:false,checkAgentCliUpdates:false,claudeOAuthUsageEnabled:false,theme:'dark',telemetry:{optedIn:false,installId:'00000000-0000-4000-8000-000000000000'}}
writeFileSync(join(data,'orca-data.json'),JSON.stringify({schemaVersion:2,repos,settings,onboarding:{flowVersion:1,closedAt:Date.now()-5000,outcome:'completed',lastCompletedStep:5,checklist:{dismissed:true}}}))

const log=openSync(join(root,'app.log'),'a')
const launch=()=>spawn(process.env.BIN,['.','--user-data-dir='+data,'--remote-debugging-port='+PORT,'--remote-debugging-address=127.0.0.1','--no-sandbox','--enable-automation','--disable-gpu','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling','--use-mock-keychain','--password-store=basic','--proxy-server=http://127.0.0.1:9498','--proxy-bypass-list=localhost;127.0.0.1;claude.ai;auth.openai.com','--ignore-certificate-errors','--host-resolver-rules=MAP claude.ai:443 127.0.0.1:9601,MAP auth.openai.com:443 127.0.0.1:9601'],{env,stdio:['ignore',log,log],windowsHide:true})
let child=launch(),exited=0;const watch=()=>child.once('exit',()=>exited=Date.now());watch()
setTimeout(()=>{fail('watchdog 220 s');child.kill();process.exit(3)},220000).unref()
let b,page

const counts=()=>existsSync(join(root,'counts.log'))?readFileSync(join(root,'counts.log'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[]
const brief=()=>counts().map(([n,p])=>(n==='account_program_result'?'program ':'add ')+p.provider+' '+p.result+(p.reason?' '+p.reason:'')).join(' | ')
const same=list=>JSON.stringify(brief().split(' | ').sort())===JSON.stringify(list.split(' | ').sort())
const Q=a=>`#accounts-${a} [data-account-sign-in]`
const box=a=>page.evaluate(s=>{const e=document.querySelector(s);return e?[...e.querySelectorAll('button,.text-xs')].filter(x=>!x.closest('.sr-only')).map(x=>x.innerText.trim()||x.getAttribute('aria-label')).join(' / ').replace(/\s+/g,' '):null},Q(a))
const until=async(what,f,ms=20000)=>{const t=Date.now();for(;;){const v=await f();if(v)return v;if(Date.now()-t>ms){fail('waited for',what,'box',await box('claude'),'|',await box('codex'),'toast',await toast());return null}await sleep(60)}}
const toast=()=>page.evaluate(()=>[...document.querySelectorAll('[data-sonner-toast]')].map(x=>x.innerText.replace(/\s+/g,' ')).join(' || '))
const press=(a,name)=>page.evaluate(([s,n])=>{const b=[...document.querySelectorAll(s+' button')].find(x=>(x.innerText.trim()||x.getAttribute('aria-label'))===n);b?.click();return !!b},[Q(a),name])
const add=a=>page.locator('button[aria-label="Add '+(a==='claude'?'Claude':'Codex')+' account"]').first().evaluate(el=>el.click(),null,{timeout:7000})
const saved=a=>page.evaluate(async a=>(await window.api[a+'Accounts'].list()).accounts.some(x=>x.email===a+'@example.invalid'),a)
const approve=async a=>{const f=join(root,a+'.port');await until('port '+a,async()=>existsSync(f),25000);const port=readFileSync(f,'utf8');await fetch('http://localhost:'+port+(a==='codex'?'/auth/callback':'/callback')).catch(e=>fail('approve',String(e)))}
const alive=async()=>{const f=join(root,'installer.alive'),n=()=>existsSync(f)?readFileSync(f).length:0,x=n();await sleep(1500);return n()>x}
const ran=()=>existsSync(join(root,'installer.ran'))?readFileSync(join(root,'installer.ran'),'utf8').trim().split('\n').length:0
const quit=async()=>{const t=Date.now();const c=await b.newBrowserCDPSession();void c.send('Browser.close').catch(()=>{});for(let i=0;i<100&&!exited;i++)await sleep(200);return exited?exited-t:null}
const openSettings=async()=>{for(let n=0;n<6;n++){if(await page.locator('button,[role=tab]').filter({hasText:/^AI (Provider )?Accounts$/i}).count())break;await page.evaluate(()=>document.querySelector('button[aria-label="Settings"]')?.click());await sleep(900)}
 await page.locator('button,[role=tab]').filter({hasText:/^AI (Provider )?Accounts$/i}).first().evaluate(el=>el.click(),null,{timeout:8000});await page.waitForSelector('#accounts-claude',{state:'attached',timeout:10000})}

const run={
 async cli(){
  await add('claude');await until('offer',async()=>/Install Claude CLI to continue/.test(await box('claude')||''))
  await sleep(1000);check(!existsSync(join(root,'installer.ran')),'nothing runs before Install')
  writeFileSync(join(root,'installer.fail'),'');await press('claude','Install')
  await until('failed',async()=>/Couldn't install Claude CLI/.test(await box('claude')||''),45000)
  rmSync(join(root,'installer.fail'));await press('claude','Try again')
  await until('running',async()=>/Installing Claude CLI/.test(await box('claude')||'')&&existsSync(join(root,'installer.alive')),45000)
  if(slowPs)check(existsSync(join(root,'ps-profile-slept')),'slow PowerShell profile actually ran')
  writeFileSync(join(root,'installer.go'),'')
  if(win)await until('box away',async()=>await box('claude')===null,45000)
  else await until('link',async()=>/Orca adds/.test(await box('claude')||'')&&!await page.locator(Q('claude')+' button').first().isDisabled(),45000)
  await approve('claude');await until('claude saved',()=>saved('claude'),25000)
  await add('codex');await until('codex offer',async()=>/Install Codex CLI to continue/.test(await box('codex')||''))
  await press('codex','Install')
  await until('codex link',async()=>/Orca adds/.test(await box('codex')||'')&&!await page.locator(Q('codex')+' button').first().isDisabled(),45000)
  await approve('codex');await until('codex saved',()=>saved('codex'),25000)
  check(same('program claude failed other | program claude ok | add claude ok | program codex ok | add codex ok'),'counts',brief())
 },

 async codexcli(){
  writeFileSync(join(root,'installer.go'),'');await add('codex');await until('offer',async()=>/Install Codex CLI/.test(await box('codex')||''))
  await press('codex','Install');await until('link',async()=>/Orca adds/.test(await box('codex')||'')&&!await page.locator(Q('codex')+' button').first().isDisabled(),45000)
  await sleep(600);await approve('codex');await until('saved',()=>saved('codex'),25000);await sleep(2000)
  check(ran()===1,'installer ran once',ran());check(same('program codex ok | add codex ok'),'counts',brief())
 },

 async focus(){
  const a=win?'codex':'claude',label=win?'Install Codex CLI':'Install Claude CLI'
  const f=()=>page.evaluate(()=>{const e=document.activeElement;return e?.tagName+' '+(e?.getAttribute('aria-label')||e?.innerText||e?.className||'').slice(0,60)})
  await add(a);await until('offer',async()=>new RegExp(label).test(await box(a)||''))
  await page.evaluate(s=>{[...document.querySelectorAll(s+' button')].find(x=>x.innerText.trim()==='Install').focus()},Q(a))
  await page.keyboard.press('Enter')
  await until('runs',async()=>existsSync(join(root,'installer.alive')),45000)
  if(slowPs)check(existsSync(join(root,'ps-profile-slept')),'slow PowerShell profile actually ran')
  check(/Installing/.test(await box(a)||''),'still Installing during slow start',await box(a))
  await sleep(1000);writeFileSync(join(root,'installer.go'),'')
  await until('link',async()=>/Orca adds/.test(await box(a)||''),45000);await sleep(500)
  const at=await f();check(/Open browser/.test(at),'focus at sign-in',at)
  await press(a,'Cancel sign-in');await until('focus cancel gone',async()=>await box(a)===null,10000)
 },

 async refreshcli(){
  await until('repo hydrated',()=>page.evaluate(()=>{const s=window.__store.getState();return s.workspaceSessionReady!==false&&s.hydrationSucceeded!==false&&s.repos.length===1}),20000)
  await add('claude');await until('offer',async()=>/Install Claude CLI to continue/.test(await box('claude')||''))
  await press('claude','Install');await until('running',async()=>/Installing Claude CLI/.test(await box('claude')||'')&&existsSync(join(root,'installer.alive')),30000)
  const setupKey=await page.evaluate(()=>Object.keys(window.__store.getState().tabsByWorktree).find(k=>k.startsWith('ephemeral-setup-terminal:'))||null)
  const staleId='repo-a::/nonexistent/stale-worktree'
  await page.evaluate(id=>window.__store.setState(s=>({activeTabTypeByWorktree:{...s.activeTabTypeByWorktree,[id]:'terminal'}})),staleId)
  await page.evaluate(()=>window.__store.getState().fetchAllWorktrees());await sleep(4000)
  const after=await page.evaluate(([sk,st])=>{const s=window.__store.getState();return{stalePurged:s.activeTabTypeByWorktree[st]===undefined,setupTabs:s.tabsByWorktree[sk]?.length??0}},[setupKey,staleId])
  check(after.stalePurged&&after.setupTabs===1,'refresh kept setup terminal and purged stale',after)
  check(await alive(),'installer alive after refresh');writeFileSync(join(root,'installer.go'),'')
  await until('sign-in goes on',async()=>existsSync(join(root,'claude.port')),30000);await approve('claude');await until('claude saved',()=>saved('claude'))
  await page.evaluate(()=>window.__store.getState().fetchAllWorktrees());await sleep(500)
  check(await page.evaluate(sk=>window.__store.getState().tabsByWorktree[sk]===undefined,setupKey),'closed setup terminal purged')
  check(ran()===1&&same('program claude ok | add claude ok'),'counts',brief())
 },

 async leavecli(){
  await add('claude');await until('offer',async()=>/Install Claude/.test(await box('claude')||''))
  await press('claude','Install');await until('runs',async()=>existsSync(join(root,'installer.alive')),30000)
  check(await alive(),'installer alive')
  await page.evaluate(()=>window.__store.getState().closeSettingsPage());await sleep(2500)
  check(!await alive()&&!existsSync(join(root,'claude.starts')),'installer stopped with Settings')
  check(same('program claude cancelled | add claude cancelled'),'counts',brief())
 },

 async section(){
  await add('claude');await until('offer',async()=>/Install Claude CLI/.test(await box('claude')||''))
  await press('claude','Install');await until('runs',async()=>existsSync(join(root,'installer.alive')),30000)
  await sleep(1000)
  await page.locator('button').filter({hasText:/^Appearance$/}).first().evaluate(e=>e.click())
  const shownNow=()=>page.evaluate(s=>{const e=document.querySelector(s);return !!e&&e.checkVisibility()},Q('claude'))
  await until('hidden',async()=>!(await shownNow()),8000)
  await sleep(1500);check(await alive(),'installer goes on while hidden')
  // Also finish while hidden to exercise onSideEffect command-finished path!
  writeFileSync(join(root,'installer.go'),'')
  await until('sign-in goes on while hidden',async()=>existsSync(join(root,'claude.port')),30000)
  await page.locator('button,[role=tab]').filter({hasText:/^AI (Provider )?Accounts$/i}).first().evaluate(e=>e.click())
  await sleep(1000);await approve('claude');await until('saved',()=>saved('claude'))
  check(ran()===1&&same('program claude ok | add claude ok'),'counts',brief())
 },

 async slowshell(){
  appendFileSync(join(home,mac?'.zshrc':'.bash_profile'),'SECONDS=0; while ((SECONDS<10)); do :; done\n')
  writeFileSync(join(root,'installer.go'),'');await add('claude')
  await until('offer',async()=>/Install Claude CLI/.test(await box('claude')||''),30000)
  await press('claude','Install');await until('install',async()=>/Installing/.test(await box('claude')||''))
  await until('left installing',async()=>!/Installing/.test(await box('claude')||''),40000)
  await until('sign-in',async()=>existsSync(join(root,'claude.port')),25000);await approve('claude');await until('saved',()=>saved('claude'))
  check(ran()===1&&same('program claude ok | add claude ok'),'slowshell counts',brief())
 },

 async cancelrun(){
  writeFileSync(join(root,'installer.go'),'');await add('codex')
  await until('offer',async()=>/Install Codex CLI/.test(await box('codex')||''))
  await press('codex','Install');await until('link',async()=>/Orca adds/.test(await box('codex')||'')&&!await page.locator(Q('codex')+' button').first().isDisabled(),45000)
  await sleep(800);await press('codex','Cancel sign-in');await sleep(2500)
  check(ran()===1&&same('program codex ok | add codex cancelled'),'counts',brief())
 }
}

const attach=async()=>{b=null;page=null
 for(let n=0;n<120&&!page&&!exited;n++){await sleep(400)
  if(!b)b=await chromium.connectOverCDP('http://127.0.0.1:'+PORT,{timeout:1500}).catch(()=>null)
  for(const p of b?.contexts()[0]?.pages()||[])if(await p.evaluate(()=>!!document.querySelector('button[aria-label="Settings"],#accounts-claude')||/AI (Provider )?Accounts/.test(document.body?.innerText??'')).catch(()=>false))page=p}
 if(!page)throw Error('no window, process ended: '+!!exited)
 page.on('pageerror',e=>say('page error',String(e).slice(0,200)))
 await page.setViewportSize({width:1152,height:900});await sleep(1200);await openSettings();await sleep(1200)
 await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Stay in terminal')?.click());await sleep(400)}

try{
 await attach()
 await run[base]()
}catch(e){fail('crash',String(e).slice(0,600));say('log',readFileSync(join(root,'app.log'),'utf8').slice(-2500).replace(/\n/g,' ¶ '))}
finally{
 for(const {p,prev} of psProfiles){try{if(prev===null)rmSync(p,{force:true});else writeFileSync(p,prev)}catch{}}
 if(win)reg(oldPath)
 if(!exited){const ms=b?await quit():null;if(ms===null)child.kill()}
 say('done in s',Math.round((Date.now()-t00)/1000));process.exit(process.exitCode??0)
}
