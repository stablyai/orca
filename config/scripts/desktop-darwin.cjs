process.umask(0o077)
const fs=require('node:fs'),{join}=require('node:path'),cp=require('node:child_process'),http=require('node:http'),https=require('node:https'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite')
const work=process.cwd(),{_electron}=require(join(work,'node_modules/playwright-core'))
const {HOME:home,RUNNER_TEMP:temp,QA_HEAD:head,QA_AGY:agy}=process.env
const run=(f,args,opts={})=>cp.execFileSync(f,args,{encoding:'utf8',timeout:16000,stdio:['pipe','pipe','pipe'],...opts})
const sec=(...args)=>run('/usr/bin/security',args)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const assert=(v,m)=>{if(!v)throw Error(m)}
const wait=async(fn,n=55000)=>{for(let e=Date.now()+n;Date.now()<e;){if(await fn())return;await sleep(500)}throw Error('timeout '+fn)}
const mkdir=p=>fs.mkdirSync(p,{recursive:true}),read=p=>fs.readFileSync(p,'utf8'),write=fs.writeFileSync,exists=fs.existsSync
const log=(...x)=>console.log('RECOVERY',...x)
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
function token(k){
 const email='qa-agy-'+k+'@example.test',now=Math.floor(Date.now()/1000)
 return JSON.stringify({auth_method:'consumer',id_token:enc({alg:'none',typ:'JWT'})+'.'+enc({iss:'https://accounts.google.com',sub:'qa_'+k,email,email_verified:true,iat:now,exp:now+3600})+'.qa',id_token_email:email,token:{access_token:'ya29.qa-fake-agy-access-'+k,refresh_token:'1//qa-fake-agy-refresh-'+k,token_type:'Bearer',expiry:new Date((now+3600)*1000).toISOString()}})
}
let state
function serve(req,res){
 let bufs=[];req.on('data',x=>bufs.push(x));req.on('end',()=>{
 try{
 let raw=Buffer.concat(bufs);if(req.headers['content-encoding']==='gzip')raw=require('zlib').gunzipSync(raw)
 const j=raw.length?JSON.parse(raw.toString()):{},q=j.request||j,u=req.url.split('?')[0],a=(req.headers.authorization||'').includes('qa-fake-agy-access-b')?'B':'A'
 const send=(x,status=200,type='application/json')=>{const d=typeof x==='string'?x:JSON.stringify(x);res.writeHead(status,{'Content-Type':type,'Content-Length':Buffer.byteLength(d)});res.end(d)}
 if(/userinfo/i.test(u))return send({id:'qa_'+a.toLowerCase(),email:'qa-agy-'+a.toLowerCase()+'@example.test',verified_email:true,name:'QA'})
 if(u.includes('loadCodeAssist'))return send({cloudaicompanionProject:'test-project',currentTier:{id:'standard-tier',name:'Google AI Pro'}})
 if(u.includes('fetchAvailableModels'))return send({models:{'gemini-2.5-pro':{displayName:'Gemini 2.5 Pro',model:'MODEL_PLACEHOLDER_M318',apiProvider:'API_PROVIDER_GOOGLE_GEMINI',modelProvider:'MODEL_PROVIDER_GOOGLE',recommended:true,maxTokens:1048576,maxOutputTokens:65536,quotaInfo:{remainingFraction:1,resetTime:'2030-01-01T00:00:00Z'},isDefault:true}},agentModelSorts:[{displayName:'Recommended',groups:[{modelIds:['gemini-2.5-pro']}]}],defaultAgentModelId:'gemini-2.5-pro'})
 if(u.includes('retrieveUserQuota'))return send({buckets:[{modelId:'gemini-2.5-pro',remainingFraction:1,resetTime:'2030-01-01T00:00:00Z'}]})
 if(!u.includes('enerateContent'))return send({})
 const body=JSON.stringify(q.contents||[]),tools=!!q.tools?.length,at=Date.now(),tick=!body.includes('Continue where')&&!!state.quota&&at-state.quota>15000&&body.includes('WAKEONCE')&&!body.includes('NEXTQUERY'),cont=body.includes('Continue where')
 const tag=['PEERLIMIT','NEXTQUERY','RUNPROBE'].find(x=>body.includes(x))||'aux'
 const receipt=body.match(/(?:PASS|FAIL expected 10 got 11) RECEIPT_[a-f0-9]{16}/)?.[0]
 const {mode}=state
 if(tools){state.requests.push({a,tag,at,receipt,tick,cont});log(mode,at,a,tag,receipt||'',tick?'wake':'',cont?'continue':'')}
 const quota=()=>{state.quota??=at;log(mode,429,a);return send({error:{code:429,status:'RESOURCE_EXHAUSTED',message:mode==='pass'||mode==='schedule'&&state.resetCase?'Individual quota reached. Resets in 95s.':!state.resetCase&&['schedule','status'].includes(mode)?'Individual quota reached. Resets in 19 minutes.':'Individual quota reached. Resets in 19s.'}},429)}
 let part={text:'OK'}
 if(tools&&tag==='PEERLIMIT'&&a==='A')return quota()
 if(tools&&tag==='NEXTQUERY')part={text:'FOLLOWUP'}
 if(tools&&tag==='RUNPROBE'){
 if(!state.started&&mode!=='tools'){
 state.started=at
 part={functionCall:['schedule','status'].includes(mode)?{name:'schedule',args:state.sameTurn?{DurationSeconds:65,Prompt:'WAKEONCE'}:{IsDaemon:true,CronExpression:'@every 60s',MaxIterations:1,Prompt:'WAKEONCE'}}:{name:'run_command',args:{toolSummary:'Run project',CommandLine:['pass','fail'].includes(mode)?'pnpm test':'pnpm dev',WaitMsBeforeAsync:500,IsDaemon:true}}}
 }else if(mode==='schedule'&&tick)part={text:'TIMER_DELIVERED'}
 else if(mode==='schedule'&&!state.sameTurn&&!body.includes('LIMITNOW'))part={text:'TIMER_BOOKED'}
 else if(a==='A'&&!receipt&&!cont)return quota()
 else if(receipt&&!cont)part={text:'REPORT '+receipt}
 else if(cont)part={text:'CONTINUED'}
 else part={text:'STARTED'}
 }
 const response={candidates:[{content:{role:'model',parts:[part]},finishReason:'STOP',index:0}],usageMetadata:{promptTokenCount:30,candidatesTokenCount:10,totalTokenCount:40}}
 const release=()=>send('data: '+JSON.stringify(j.request?{response}:response)+'\n\n',200,'text/event-stream')
 if(tools&&tag==='RUNPROBE'&&mode==='schedule'&&tick)state.releaseTimer=release
 else release()
 }catch{res.writeHead(503);res.end()}})
}
function mcp(req,res){
 let data='';req.on('data',x=>data+=x);req.on('end',()=>{
 if(req.method!=='POST'){res.writeHead(405);return res.end()}
 const {id,method,params}=JSON.parse(data)
 if(id==null){res.writeHead(202);return res.end()}
 let result={}
 if(method==='initialize')result={protocolVersion:params.protocolVersion,serverInfo:{name:'qaprobe',version:'1.0'},capabilities:{tools:{}}}
 if(method==='tools/list'){state.hit++;log('tools/list');result={tools:[{name:'readprobe',description:'Check QA value',inputSchema:{type:'object',properties:{}}}]}}
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id,result}))
 })
}
const base=join(temp,'recovery'),cert=join(base,'cert'),key=join(base,'key'),proxy='http://127.0.0.1:9651'
const secret=crypto.randomBytes(18).toString('hex')
async function test(scenario,index){
 const resetCase=['reset-pick','person'].includes(scenario),sameTurn=resetCase||scenario==='limited',mode=sameTurn?'schedule':scenario
 state={mode,requests:[],hit:0,sameTurn,resetCase}
 const {requests}=state,root=join(base,scenario),data=join(root,'data'),repo=join(root,'repo'),tmp=join(root,'tmp'),chain=join(root,'fixture.keychain-db')
 const env={PSModuleAnalysisCachePath:process.env.PSModuleAnalysisCachePath,HOME:home,USER:process.env.USER,LOGNAME:process.env.LOGNAME,PATH:process.env.PATH,SHELL:'/bin/zsh',LANG:'en_US.UTF-8',USERPROFILE:home,TMP:tmp,TEMP:tmp,TMPDIR:tmp,CLAUDE_CONFIG_DIR:join(root,'.claude'),CODEX_HOME:join(root,'.codex'),ORCA_BACKGROUND_LAUNCH:'1',ORCA_E2E_HEADLESS:'1',NODE_ENV:'development',...(process.env.SECURITYSESSIONID?{SECURITYSESSIONID:process.env.SECURITYSESSIONID}:{}),...(process.env.__CF_USER_TEXT_ENCODING?{__CF_USER_TEXT_ENCODING:process.env.__CF_USER_TEXT_ENCODING}:{}),ORCA_E2E_HOME_DIR:home,ORCA_E2E_USER_DATA_DIR:data,ORCA_DISABLE_MACOS_LOGIN_SHELL:'1',AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'1',AGY_CLI_DISABLE_AUTO_UPDATE:'true',DISABLE_AUTOUPDATER:'1',DO_NOT_TRACK:'1',HTTP_PROXY:proxy,HTTPS_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost',SSL_CERT_FILE:cert,NODE_EXTRA_CA_CERTS:cert,XDG_CONFIG_HOME:join(root,'.config'),XDG_CACHE_HOME:join(root,'.cache'),XDG_DATA_HOME:join(root,'.local','share'),XDG_STATE_HOME:join(root,'.local','state'),COREPACK_ENABLE_NETWORK:'0'}
 for(const d of [data,tmp,repo,env.XDG_CONFIG_HOME,env.XDG_DATA_HOME,env.XDG_CACHE_HOME])mkdir(d)
 const gem=join(home,'.gemini'),app=join(gem,'antigravity-cli'),file=join(app,'antigravity-oauth-token')
 if(index&&exists(gem))fs.renameSync(gem,join(root,'previous-gemini'))
 mkdir(app);mkdir(join(gem,'config'))
 sec('create-keychain','-p',secret,chain);sec('unlock-keychain','-p',secret,chain);sec('default-keychain','-s',chain);sec('list-keychains','-s',chain)
 for(const name of ['Orca Dev','Orca','Electron','Chromium'])sec('add-generic-password','-A','-s',name+' Safe Storage','-a',name,'-w','temporary-fixture-only',chain)
 const seed=k=>{
 const t=token(k);write(file,t)
 const encoded='go-keyring-base64:'+Buffer.from(t).toString('base64')
 run('/usr/bin/security',['-i'],{input:'add-generic-password -U -T /usr/bin/security -s "gemini" -a "antigravity" -w '+encoded+' "'+chain+'"\n'})
 assert(sec('default-keychain').includes(chain)&&sec('find-generic-password','-s','gemini','-a','antigravity','-w').trim()===encoded,'fixture Keychain mismatch')
 }
 seed('a')
 const devport=9720+index
 write(join(repo,'package.json'),JSON.stringify({name:'synthetic-cart',private:true,scripts:{test:'node test.cjs',dev:'node dev.cjs'}}))
 write(join(repo,'test.cjs'),"const fs=require('fs');fs.appendFileSync('starts',Date.now()+' '+process.pid+'\\n');setTimeout(()=>{const actual="+(mode==='fail'?11:10)+";const result=(actual===10?'PASS':'FAIL expected 10 got 11')+' RECEIPT_'+require('crypto').randomBytes(8).toString('hex');fs.appendFileSync('results',result+'\\n');console.log(result);process.exitCode=actual===10?0:1},60000)")
 write(join(repo,'dev.cjs'),"const id=require('crypto').randomBytes(8).toString('hex');require('http').createServer((q,r)=>r.end(id)).listen("+devport+",'127.0.0.1',()=>{require('fs').appendFileSync('starts',id+'\\n');console.log('ready')});setTimeout(()=>process.exit(),250000)")
 const git=args=>run('git',args,{cwd:repo,env})
 git(['init','-q','-b','main']);git(['add','package.json','test.cjs','dev.cjs']);git(['-c','user.name=QA','-c','user.email=qa@example.test','commit','-qm','initial'])
 const cli=join(root,process.platform==='win32'?'claude.cmd':'claude')
 const stub=join(root,'stub.cjs'),launchLog=join(root,'launch.jsonl')
 write(stub,"// Model stream-json initialize and short prompt turns without a real Claude CLI; generated wrappers pass the launch log first.\nconst { execFileSync } = require('node:child_process')\nconst { randomUUID } = require('node:crypto')\nconst fs = require('node:fs')\n\nconst [launchLog, ...args] = process.argv.slice(2)\nfs.appendFileSync(launchLog, `${JSON.stringify({ pid: process.pid, args })}\\n`)\n\nif (args.includes('--version') || args.includes('-v')) {\n  process.stdout.write('2.1.280 (Claude Code)\\n')\n  process.exit(0)\n}\n\nfunction argValue(name) {\n  const joined = args.find((arg) => arg.startsWith(`${name}=`))\n  if (joined) {\n    return joined.slice(name.length + 1)\n  }\n  const index = args.indexOf(name)\n  return index !== -1 ? args[index + 1] : undefined\n}\n\nconst sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID()\nconst write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\\n`)\nconst initializeResponse = {\n  commands: [],\n  models: [{ value: 'default', displayName: 'Default', description: '' }],\n  account: {},\n  output_style: 'default',\n  available_output_styles: ['default']\n}\n\n// A prompt containing \"slow\" runs until it is interrupted; one containing \"plugin-ui\" first gets the\n// frames a plugin's `$.ui.status` and `$.ui.toast` calls produce in stream-json mode; one containing\n// \"stream-load\" streams continuous text deltas and periodic tool steps until interrupted.\nconst TURN_MS = 500\nconst SLOW_TURN_MS = 60_000\nconst STREAM_LOAD_INTERVAL_MS = 200\nconst STREAM_LOAD_TOOL_EVERY = 25\nconst STREAM_LOAD_MAX_MS = 600_000\nlet turnTimer = null\nlet streamLoadTimer = null\nlet turnCount = 0\n\n// A prompt containing \"long-reply\" gets an ~8 KB markdown answer (prose, code blocks, a table), the size of a real turn.\nfunction longReply() {\n  turnCount += 1\n  const parts = [`## Turn ${String(turnCount)}: what changed\\n`]\n  for (let block = 0; block < 4; block += 1) {\n    parts.push(\n      `The handler in step ${String(block + 1)} reads the pending rows, groups them by owner and writes one batch, so a burst of updates costs a single flush instead of one per row. It keeps the last committed fence and drops stale replies.\\n`,\n      `\\`\\`\\`ts\\nexport function flush${String(turnCount)}x${String(block)}(rows: Row[]): Batch {\\n  const byOwner = new Map<string, Row[]>()\\n  for (const row of rows) {\\n    const list = byOwner.get(row.owner) ?? []\\n    list.push(row)\\n    byOwner.set(row.owner, list)\\n  }\\n  return { owners: [...byOwner.keys()], size: rows.length, fence: ${String(turnCount * 10 + block)} }\\n}\\n\\`\\`\\`\\n`\n    )\n  }\n  parts.push('| File | Added | Deleted |\\n| --- | ---: | ---: |')\n  for (let row = 0; row < 12; row += 1) {\n    parts.push(\n      `| src/area-${String(row)}/flush-${String(turnCount)}.ts | ${String(row * 7 + 3)} | ${String(row * 2)} |`\n    )\n  }\n  const text = parts.join('\\n')\n  return text.length >= 8_000\n    ? text\n    : `${text}\\n\\n${'Checked each owner batch against the fence. '.repeat(Math.ceil((8_000 - text.length) / 44))}`\n}\n\nfunction promptText(message) {\n  const content = message?.content\n  if (typeof content === 'string') {\n    return content\n  }\n  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('\\n') : ''\n}\n\nfunction clearActiveTurnTimers() {\n  if (turnTimer) {\n    clearTimeout(turnTimer)\n    turnTimer = null\n  }\n  if (streamLoadTimer) {\n    clearInterval(streamLoadTimer)\n    streamLoadTimer = null\n  }\n}\n\nfunction startTurn(frame) {\n  clearActiveTurnTimers()\n  // What the agent was sent, beside the launch log, so a spec can read its exact input.\n  fs.appendFileSync(\n    launchLog.replace(/\\.jsonl$/, '-inputs.jsonl'),\n    `${JSON.stringify(frame.message)}\\n`\n  )\n  // The CLI's --replay-user-messages echo, which opens the turn.\n  write({ ...frame, isReplay: true })\n  const emit=x=>write({session_id:sessionId,uuid:randomUUID(),parent_tool_use_id:null,...x})\n  const say=text=>emit({type:'assistant',message:{role:'assistant',content:[{type:'text',text}]}})\n  const result=()=>emit({type:'result',subtype:'success',is_error:false,result:'done'})\n  if(promptText(frame.message).includes('NEXTQUERY')){say('FOLLOWUP');result();return}\n  emit({type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:'cmd',name:'Bash',input:{command:'sleep 5',run_in_background:true}}]}})\n  emit({type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'cmd',content:'Command running in background with ID: task'}]},tool_use_result:{backgroundTaskId:'task'}})\n  emit({type:'system',subtype:'task_started',task_id:'task',tool_use_id:'cmd',task_type:'local_bash',description:'sleep'})\n  const rate_limit_info={status:'rejected',rateLimitType:'five_hour',resetsAt:Math.floor(Date.now()/1000)+23}\n  emit({type:'assistant',api_error:'usage_limit_reached',api_error_params:{rate_limit_info},message:{role:'assistant',content:[{type:'text',text:'Usage limit reached'}]}})\n  emit({type:'result',subtype:'success',is_error:true,result:'Usage limit reached'})\n  setTimeout(()=>{\n    emit({type:'system',subtype:'init',model:'claude-fake',tools:[],cwd:process.cwd()})\n    emit({type:'system',subtype:'task_notification',task_id:'task',tool_use_id:'cmd',status:'completed',summary:'done'})\n    say('REPORT_COMMITTED');result()\n  },4500)\n}\nfunction interruptTurn() {\n  if (!turnTimer && !streamLoadTimer) {\n    return\n  }\n  clearActiveTurnTimers()\n  write({\n    type: 'result',\n    subtype: 'error_during_execution',\n    is_error: true,\n    session_id: sessionId,\n    parent_tool_use_id: null\n  })\n}\n\nlet buffer = ''\nlet initSent = false\nprocess.stdin.setEncoding('utf8')\nprocess.stdin.on('data', (chunk) => {\n  buffer += String(chunk)\n  let index\n  while ((index = buffer.indexOf('\\n')) !== -1) {\n    const line = buffer.slice(0, index).trim()\n    buffer = buffer.slice(index + 1)\n    let frame\n    try {\n      frame = line ? JSON.parse(line) : null\n    } catch {\n      frame = null\n    }\n    fs.appendFileSync(\n      `${launchLog}.requests.jsonl`,\n      `${JSON.stringify({\n        pid: process.pid,\n        type: frame?.type ?? null,\n        subtype: frame?.request?.subtype ?? null\n      })}\\n`\n    )\n    if (frame?.type === 'user') {\n      startTurn(frame)\n      continue\n    }\n    if (frame?.type !== 'control_request') {\n      continue\n    }\n    const subtype = frame.request?.subtype\n    if (subtype === 'interrupt') {\n      interruptTurn()\n    }\n    write({\n      type: 'control_response',\n      response: {\n        subtype: 'success',\n        request_id: frame.request_id,\n        response: subtype === 'initialize' ? initializeResponse : {}\n      }\n    })\n    if (subtype === 'initialize' && !initSent) {\n      initSent = true\n      write({\n        type: 'system',\n        subtype: 'init',\n        session_id: sessionId,\n        uuid: randomUUID(),\n        model: 'claude-fake',\n        cwd: process.cwd(),\n        tools: [],\n        mcp_servers: [],\n        permissionMode: 'default',\n        slash_commands: [],\n        apiKeySource: 'none',\n        output_style: 'default'\n      })\n    }\n  }\n})\nprocess.stdin.on('end', () => process.exit(0))\n")
 const line='"'+process.execPath+'" "'+stub+'" "'+launchLog+'" '
 write(cli,process.platform==='win32'?'@echo off\r\n'+line+'%*\r\n':'#!/bin/sh\nexec '+line+'"$@"\n',{mode:0o700})
 const settings={agentPermissionDefault:'full-access',agentPermissionOverrides:{},workspaceDir:join(root,'workspaces'),agentStatusHooksEnabled:true,automaticAccountSwitching:true,automaticAccountSwitchingByProvider:{antigravity:false,claude:false},nativeChatAutoContinueAfterUsageLimit:false,nativeChatAutoContinueAfterUsageLimitDefaultedOn:true,nativeChatInheritShellEnvironment:false,agentDefaultSurface:'chat',nativeChatProviders:{antigravity:true,claude:true},agentCmdOverrides:{antigravity:agy,claude:cli},automaticAccountSwitchFloors:{antigravity:Date.now()-60000},telemetry:{optedIn:false}}
 write(join(data,'settings.json'),JSON.stringify(settings));write(join(data,'orca-data.json'),JSON.stringify({settings,onboarding:{flowVersion:4,closedAt:1,outcome:'completed',lastCompletedStep:5}}))
 let desktop,db
 const server=async()=>fetch('http://127.0.0.1:'+devport).then(r=>r.text()).catch(()=>null)
 const check=async()=>assert(await server()===read(join(repo,'starts')).trim(),'dev server lost')
 const same=['reset','tools','status'].includes(mode)
 let page
 const boot=async()=>{ desktop=await _electron.launch({args:[work,'-ApplePersistenceIgnoreState','YES','--use-mock-keychain','--password-store=basic','--user-data-dir='+data],env,timeout:50000})
 page=await desktop.firstWindow({timeout:40000})
 await page.setViewportSize({width:1440,height:900})
 assert(await desktop.evaluate(({app},d)=>{const real=process.getBuiltinModule('fs').realpathSync;return real(app.getPath('userData'))===real(d)&&real(app.getPath('home'))===real(process.env.HOME)},data),'wrong app profile')
 await page.waitForFunction(()=>window.api?.runtime?.call!==undefined)
 }
 try{
 await boot()
 const rpc=async(method,params,orch=false)=>{const r=await page.evaluate(a=>window.api.runtime.call(a),{method,params,...(orch?{orchestration:{contractVersion:1,requestId:crypto.randomUUID()}}:{})});if(r.ok===false)throw Error(method+' '+(r.error?.code||'failed'));return r.result??r.data??r}
 const target={runtime:'host'}
 await sleep(2000)
 await page.evaluate(path=>window.api.repos.add({path,kind:'git'}),repo)
 const start=async text=>{const x=await rpc('agent.launch',{agent:scenario==='claude'?'claude':'antigravity',surface:'chat',sessionOptions:{permissionMode:'full-access',...(scenario==='claude'?{}:{model:'gemini-2.5-pro'})},target:{kind:'existing',worktree:'path:'+repo},prompt:{text,delivery:'submit'},presentation:'background'});const a=x.outcome??x;return a.sessionId??a.orcaSessionId??String(a.handle).split(':').pop()}
 if(mode==='status'){await start('SETUP');await sleep(6000)}
 if(mode==='claude')await page.evaluate(async()=>{
 window.testStatus={states:[],ends:[],frames:[]}
 for(const method of ['agentSession.subscribeStatus','agentSession.subscribeTurnCompletions']){
 await window.api.runtime.subscribe({method,params:method.endsWith('Status')?{}:{includePrompts:true}},r=>{
 const x=r.result;window.testStatus.frames.push(x?.type??r.error?.code??Object.keys(r));if(x?.type==='snapshot')window.testStatus.states.push(...x.sessions)
 if(x?.type==='status')window.testStatus.states.push(x.session)
 if(x?.type==='completion')window.testStatus.ends.push(x.completion)
 })
 }
 })
 const chat=await start('RUNPROBE')
 log(mode,'launched')
 db=new DatabaseSync(join(data,'agent-session-domain.db'),{readOnly:true})
 const rows=()=>db.prepare('select payload_json,owner_fence from journal_items where session_id=? order by ordinal').all(chat).map(x=>({fence:x.owner_fence,...JSON.parse(x.payload_json).body}))
 const replies=t=>rows().filter(x=>x.role==='assistant'&&x.blocks.some(y=>y.text?.includes(t)))
 const turns=()=>rows().filter(x=>x.kind==='turn')
 const done=()=>turns().at(-1)?.state==='completed'
 await wait(()=>done()&&turns()[0].outcome==='failure'&&rows().some(x=>x.failure?.kind==='usageLimitReached'),60000)
 log(scenario,'limit',rows().find(x=>x.failure?.kind==='usageLimitReached').failure.usageLimit?.resetsAt,Date.now())
 await wait(()=>replies('REPORT_COMMITTED').length===1&&turns()[1]?.state==='completed',60000)
 assert(turns()[1].originCallIds?.length&&turns()[1].outcome==='success','missing report origin')
 log(scenario,'report',turns()[1].originCallIds.length,Date.now())
 await rpc('agent.send',{id:chat,text:'NEXTQUERY'},true)
 await wait(()=>replies('FOLLOWUP').length===1&&done(),60000)
 await sleep(2500)
 const sends=read(join(root,'launch-inputs.jsonl')).split('\n').filter(x=>x.includes('NEXTQUERY'))
 assert(sends.length===1&&turns().length===3&&turns()[2].fence>turns()[1].fence,'expected one delivery on a fresh process')
 log('PASS',scenario,JSON.stringify(turns().map(x=>[x.fence,x.state,x.outcome])))
 }catch(e){
 if(db)log(mode,'journal',db.prepare('select payload_json from journal_items order by ordinal desc limit 8').all().map(r=>JSON.parse(r.payload_json).body).map(x=>[x.kind,x.failure?.kind,x.state,x.outcome]))
 throw e
 }finally{db?.close();if(desktop){const proc=desktop.process();await Promise.race([desktop.close(),sleep(15000)]);if(proc.exitCode===null&&proc.signalCode===null){log('forced fixture cleanup');proc.kill()}};log(mode,'closed')}
}
async function main(){
 assert(process.platform==='darwin'&&process.env.QA_HOST==='github-hosted'&&process.env.GITHUB_ACTIONS==='true'&&run('git',['rev-parse','HEAD']).trim()===head,'host or revision mismatch')
 assert(!exists(join(home,'.gemini','antigravity-cli','antigravity-oauth-token')),'unexpected login')
 mkdir(base)
 write(join(base,'cert.cnf'),'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=qa-local\n[ext]\nsubjectAltName=DNS:daily-cloudcode-pa.googleapis.com,DNS:cloudcode-pa.googleapis.com,DNS:*.googleapis.com\n')
 run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,'-out',cert,'-config',join(base,'cert.cnf')])
 const secure=https.createServer({key:read(key),cert:read(cert)},serve)
 secure.on('tlsClientError',e=>log('TLS',e.code))
 const sink=http.createServer((q,r)=>{r.writeHead(503);r.end()})
 sink.on('connect',(q,s,buffer)=>{
 if(!['www.googleapis.com:443','daily-cloudcode-pa.googleapis.com:443','cloudcode-pa.googleapis.com:443'].includes(q.url)){s.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');return}
 s.write('HTTP/1.1 200 Connection Established\r\n\r\n')
 if(buffer.length)s.unshift(buffer)
 secure.emit('connection',s)
 })
 await new Promise(ok=>sink.listen(9651,'127.0.0.1',ok))
 await new Promise(ok=>http.createServer(mcp).listen(9653,'127.0.0.1',ok))
 const modes=['claude']
 log('HEAD',head)
 let failures=0
 for(const [i,m] of modes.entries())try{await test(m,i)}catch(e){failures++;log('CASE FAILED',m,e.message.split('\n')[0].slice(0,110),e.stack.match(/desktop.cjs:\d+:\d+/)?.[0])}
 if(failures)throw Error('failed cases '+failures)
 log('FINISHED',head,modes.length)
}
main().then(()=>process.exit(0)).catch(e=>{log('FAILED',e.message.split('\n')[0].replaceAll(home,'<home>').replaceAll(temp,'<temp>').replace(/-p [0-9a-f]{36}/g,'-p hidden').slice(0,150),e.stack.match(/desktop.cjs:\d+:\d+/)?.[0]);process.exit(1)})
