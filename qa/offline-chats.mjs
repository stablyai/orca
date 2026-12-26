// chats in an offline WSL project (stand-in agent in the distro and on Windows, never the real CLI): new chat, existing chat, due automation, Move, controls
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { L, U, add, begin, cases, dlg, js, log, off, openIt, q, settled, start, step, verdict } from './mv.mjs'
import { asPrerelease } from './released.mjs'
import { select } from './spellings.mjs'

const TAG = 'oc', W = 'offchat', P = U(W, 'cw'), X = U(W, 'cx'), WIN = 'C:\\qa-offchat\\wp', OFFLINE = { ...off, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }
const REFUSAL = /opened from Windows are offline|project is offline|bridge.?offline/i
const STRIP = `[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.getClientRects().length)`
const wp = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`
const root = (s) => q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', s)
const setup = (why) => { throw new Error('SETUP: ' + why) }
async function until(read, ms, every = 700) { for (const t = Date.now(); Date.now() - t < ms; await q.sleep(every)) { const v = await read().catch(() => null); if (v) return v } return null }
function install() {
  log('windows agent ' + q.buildAgent()); const out = join(q.bin, 'claude-linux')
  log('linux agent ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-120))
  root(`mkdir -p /opt/qa-agent && cp '${wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude`)
  log('in the distro: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-lc', 'command -v claude; claude --version'))
}
// what each stand-in was really asked, and which agent processes live in the distro
const linux = () => root('cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null').trim().split('\n').filter(Boolean)
const windows = () => { try { return q.agentLogAll().filter((x) => x && !/rate-limit-pty-cwd/.test(x) && /offchat/i.test(x)) } catch { return [] } }
const procs = () => root('pgrep -af "[q]a-agent/claude|[l]ocal/bin/claude" | cut -c1-120').trim()
// parents tell a chat that Windows started (wsl's init) from one that the server on the host started
const tree = () => root('for p in $(pgrep -f "[q]a-agent/claude|[l]ocal/bin/claude"); do o=""; while [ "$p" -gt 1 ]; do o="$o <- $p $(cut -c1-60 /proc/$p/comm)"; p=$(cut -d" " -f4 /proc/$p/stat 2>/dev/null || echo 1); done; echo "$o"; done')
const mark = () => ({ l: linux().length, w: windows().length })
const since = (m) => ({ linux: linux().slice(m.l).map((x) => x.slice(0, 200)), windows: windows().slice(m.w).map((x) => x.slice(0, 200)) })
const view = (typed) => js(`const vis=e=>e.getClientRects().length,b=document.body.innerText;const c=composer();return {refusal:[...new Set(b.split('\\n').map(x=>x.trim()).filter(x=>new RegExp(A.re,'i').test(x)&&!/^Could not load files/.test(x)&&!x.startsWith('Offline: ')))].slice(0,5),typedInField:[...document.querySelectorAll('[contenteditable=true],textarea,input')].filter(vis).map(e=>e.value??e.innerText).filter(t=>t.includes(A.typed)),typedOnPage:b.includes(A.typed),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,300)),composer:c?.innerText??null,tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label]),strip:!!(${STRIP}),retry:[...document.querySelectorAll('button')].filter(b=>/^(Retry|Try again)$/.test(b.innerText.trim())&&vis(b)).length,tail:b.slice(-300)}`, { re: REFUSAL.source, typed })
const hosts = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`)
const chatTab = () => q.click(`const t=(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).find(t=>/chat|agent/.test(t.contentType));const e=[...document.querySelectorAll('[data-tab-id],[role=tab]')].find(e=>e.getClientRects().length&&t&&e.innerText.trim().startsWith(t.label.slice(0,12)));if(!e)return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label]).join('/');const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`)
/** the same start without the card, as the CLI and other callers ask for it */
const direct = (text) => js(`const x=await window.api.runtime.call({method:'agent.launch',params:{agent:'claude',target:{kind:'existing',worktree:'id:'+g().activeWorktreeId},surface:'chat',prompt:{text:A.text,delivery:'submit'}}}).catch(e=>'ERR '+e.message);return x`, { text })
async function chat(prompt) { let r; for (let i = 0; i < 3; i++) { r = await step('new chat ' + prompt, () => q.newChat(prompt), 900); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) return r; await q.shot(`no-card-${prompt.replace(/\W/g, '-')}-${i}`); await q.esc(); await q.sleep(4000) } return r }
const both = (m) => { const s = since(m); return [...s.linux, ...s.windows] }
const answered = (lines, typed) => lines.some((x) => x.includes(typed))

const agents = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | ? { $_.CommandLine -match 'session-id|resume' } | % { "$($_.ProcessId) since $($_.CreationDate.ToString('HH:mm:ss'))" }`).split(/\r?\n/).filter(Boolean)
const termTab = () => q.click(`const e=[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&/@|Terminal|bash/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`)
/** types a line in the terminal in front and gives its screen back */
async function shell(line) {
  log('terminal ' + await q.click(q.rect(`[...document.querySelectorAll('.xterm-screen,.xterm')].find(e=>e.getClientRects().length)`))); await q.sleep(500); await q.type(line); const W = await q.win(), e = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }; await W.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...e }); await W.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }); W.close(); await q.sleep(4000)
  return String(await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.getClientRects().length).map(e=>e.innerText).join('').slice(-900)`))
}
async function offlineChats() {
  await begin(TAG, W, ['cw', 'cx'], async () => install())
  mkdirSync(WIN, { recursive: true }); writeFileSync(join(WIN, 'a.txt'), 'base wp\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) execFileSync('git', a, { cwd: WIN })
  const plain = await add(X), wsl = await add(P), win = await add(WIN); if (!wsl?.id || !win?.id) setup('a project was not added')
  // cw: agents run on Windows, as chosen in the project's settings, with the distro's folder as working folder. cx: nothing chosen, as after adding it
  log('runtime of cw ' + JSON.stringify(await js(`return g().updateProject('repo:'+A.id,{localWindowsRuntimePreference:{kind:'windows-host'}})`, { id: wsl.id })))
  { await select(X); const m0 = mark(), r = await direct('turn-1 edit-20'); await q.sleep(10000); await q.shot('plain-online'); log('cx, online, started without the card: ' + JSON.stringify([r, since(m0)]).slice(0, 1500)) }
  if ((await hosts()).some(([d]) => /^qarun$/i.test(d))) setup('qarun already has a host')
  await select(P); let m = mark(); await chat('turn-1 edit-1'); await step('second message', () => q.say('turn-1 edit-2', 9000), 600); await q.shot('chat-before')
  log('AGENT before ' + JSON.stringify(since(m))); if (!answered(both(m), 'edit-2')) setup('no working chat in the WSL project while the bridge is online')
  verdict('5c control: the same project with the bridge online, chat starts and answers', !(await js('return g().wslBridgeOffline===true')), await js('return g().wslBridgeOffline??null'))
  log('terminal tab ' + await termTab()); await q.sleep(4000); log('variable set in the old terminal: ' + JSON.stringify((await shell('QAV=alive; echo set-$QAV')).slice(-200)))
  const due = new Date(Date.now() + 9 * 60000), made = await js(`const x=await window.api.runtime.call({method:'automation.create',params:{name:'qa-due',prompt:'turn-1 edit-8',agentId:'claude',launchSetupPatch:{surface:'chat'},repo:'id:'+A.id,workspace:'id:'+g().activeWorktreeId,workspaceMode:'existing',rrule:A.rule,dtstart:Date.now(),enabled:true}});return x.ok?{id:x.result.automation.id,next:x.result.automation.nextRunAt,setup:x.result.automation.launchSetup??x.result.automation.surface??null,mode:x.result.automation.workspaceMode,enabled:x.result.automation.enabled}:x.error??x`, { id: wsl.id, rule: `FREQ=DAILY;BYHOUR=${due.getHours()};BYMINUTE=${due.getMinutes()}` })
  log(`automation, due ${due.toISOString()}: ${JSON.stringify(made)}`)
  log('WSL hosts on ' + await js(`await g().updateSettings({experimentalWslHosts:true});await zz(2000);return g().settings.experimentalWslHosts`))
  await step('quit', () => q.quitApp()); asPrerelease(); await step('start, projects offline', () => q.startApp(TAG, OFFLINE)); await q.sleep(8000)
  if (!(await js('return g().wslBridgeOffline===true'))) setup('the app does not report the bridge as offline')
  q.hold('qarun'); log('distros running ' + q.running() + ', agents in the distro: ' + (procs() || 'none'))

  await select(P); await q.sleep(3000); log('chat tab ' + await chatTab()); await q.sleep(5000); await q.shot('old-chat'); const old = await view('edit-2'); verdict('2a existing chat: history can be read', old.typedOnPage, old)
  // the yardstick: what a terminal does here whose shell survived Orca's restart
  log('terminal tab ' + await termTab()); await q.sleep(6000); const T = await shell('echo got-$QAV-$((6*7))'); await q.shot('old-terminal'); log(`RESULT yardstick, terminal from before the restart: ${/got-alive-42/.test(T) ? 'STILL USABLE, same shell' : /got--42/.test(T) ? 'a NEW shell answers' : 'does not answer'}; screen ${JSON.stringify(T.slice(-400))}`)
  log('chat tab ' + await chatTab()); await q.sleep(3000); const before2 = agents(); log('agents alive before the message ' + JSON.stringify(before2))
  m = mark(); await step('2A message while the agent survived', () => q.say('turn-1 edit-3', 12000), 900); let s = since(m), a1 = await view('turn-1 edit-3'); await q.shot('old-chat-survivor'); log(`RESULT 2A message to the surviving agent: ${answered(both(m), 'edit-3') ? 'ANSWERED' : 'NOT ANSWERED'}, new agent process ${both(m).some((x) => / START /.test(x))}`); verdict('2A what was typed is not lost', a1.typedOnPage, a1)
  // the agent ends as it would after a crash; only stand-ins of this round are ended
  log('stand-ins ended ' + q.ps(`Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | ? { $_.ExecutablePath -like '*stand-in*' } | % { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }`).replace(/\s+/g, ' ')); await q.sleep(8000); log('agents alive ' + JSON.stringify(agents())); await q.shot('old-chat-agent-ended')
  const MSG = 'KEPT turn-1 edit-12'; m = mark(); const said = await step('2B message after the agent ended', () => q.say(MSG, 12000), 900), kept = await view(MSG); await q.shot('old-chat-said'); s = since(m)
  const typedKept = !/NO COMPOSER|NO SEND/.test(JSON.stringify(said)); verdict('2B existing chat, agent ended: the message starts no agent', typedKept ? both(m).length === 0 : null, s); verdict('2B offline text shown', typedKept ? kept.refusal.length > 0 : null, kept); verdict('2B the message is not lost', typedKept ? kept.typedOnPage || kept.typedInField.length > 0 : null, kept.typedInField)

  m = mark(); const fresh = JSON.stringify(await chat('NEW turn-1 edit-7')); await q.sleep(5000); const nv = await view('NEW turn-1 edit-7'); await q.shot('new-chat'); s = since(m)
  const pressed = !/NOCARD|NOCHAT/.test(fresh); if (!pressed) log('no chat button in the offline project: ' + fresh.slice(-600))
  verdict('1a new chat: starts no agent', pressed ? s.linux.length + s.windows.length === 0 : null, { ...s, running: procs() }); verdict('1b new chat: offline text shown', pressed ? nv.refusal.length > 0 : null, nv); verdict('1c new chat: the typed prompt is still there', pressed ? nv.typedInField.length > 0 || nv.typedOnPage : null, nv.typedInField); await q.esc()
  m = mark(); const asked = await direct('turn-1 edit-10'); await q.sleep(12000); s = since(m); await q.shot('new-chat-direct'); verdict('1d the same start without the card starts no agent', s.linux.length + s.windows.length === 0, { ...s, answer: asked }); log('agents on Windows ' + q.ps(`Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | % { "$($_.ProcessId) <- $($_.ParentProcessId) $($_.CommandLine)" }`))

  await select(X); m = mark(); const none = await direct('turn-1 edit-21'); await q.sleep(12000); s = since(m); await q.shot('plain-offline'); verdict('1e a project without a chosen runtime starts no agent either', s.linux.length + s.windows.length === 0, { ...s, answer: none })
  m = mark(); await select(WIN); await chat('turn-1 edit-5'); await step('message in the Windows chat', () => q.say('turn-1 edit-6', 9000), 600); await q.shot('windows-chat'); s = since(m); verdict('5a chat in a Windows-drive project starts and answers', answered(s.windows, 'edit-6'), s)

  if (!made?.id) verdict('3 due automation', null, made)
  else {
    const runs = () => js(`const x=await window.api.runtime.call({method:'automation.runs',params:{automationId:A.id}});return x.ok?x.result.runs.map(r=>({id:r.id.slice(0,8),status:r.status,error:r.error??r.failure??null,session:r.sessionKind,at:r.scheduledFor})):x.error`, { id: made.id })
    m = mark(); let last = ''; const first = await until(async () => { const r = await runs(), t = JSON.stringify(r); if (t !== last) { log('runs ' + t); last = t } return Array.isArray(r) && r.length && !/^(pending|dispatching|running|queued)/.test(r[0].status) && r }, Math.max(60000, due.getTime() - Date.now() + 240000), 3000)
    for (const t = Date.now(); Date.now() - t < 240000; await q.sleep(5000)) { const x = JSON.stringify(await runs()); if (x !== last) { log('runs ' + x); last = x } }
    const end = await runs(); s = since(m); verdict('3a due automation: starts no agent', first ? !answered([...s.linux, ...s.windows], 'edit-8') : null, s); verdict('3b no retry loop: one run in 4 min after it ended', first ? end.length === 1 : null, end)
    await js(`g().openAutomationsPage?.();g().setActiveView('automations');await zz(4000);return 1`); await q.shot('automations'); log('row ' + await q.click(q.rect(`[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&e.getClientRects().length&&e.innerText?.trim()==='qa-due').at(-1)`))); await q.sleep(3000); await q.shot('automation-open')
    const page = await view('qa-due'); verdict('3c the automation shows the offline reason', first ? page.refusal.length > 0 : null, { page: page.refusal, tail: page.tail, end })
    m = mark(); log('Run now ' + JSON.stringify(await js(`return window.api.runtime.call({method:'automation.runNow',params:{id:A.id}}).catch(e=>'ERR '+e.message)`, { id: made.id })).slice(0, 900)); await q.sleep(45000); s = since(m); const manual = await runs(); await q.shot('run-now'); log('runs after Run now ' + JSON.stringify(manual)); verdict('3d Run now starts no agent', !answered(both(m), 'edit-8'), s)
    log('automation off ' + JSON.stringify(await js(`const x=await window.api.runtime.call({method:'automation.delete',params:{id:A.id}});return x.ok||x.error`, { id: made.id })))
  }

  await js(`g().setActiveView('terminal');await zz(1500);return 1`); await select(P); await q.sleep(4000); const before = await view('KEPT turn-1 edit-12'); await q.shot('before-move'); log('before the move ' + JSON.stringify(before))
  log('Move in the strip: ' + await q.click(q.rect(`[...(${STRIP})?.querySelectorAll('button')||[]].find(b=>/^Move to qarun host/.test(b.innerText.trim())&&!b.disabled)`)))
  const ask = await until(dlg, 300000) && await settled(); await q.shot('dialog'); log('DIALOG ' + JSON.stringify(ask)); if (!ask) return verdict('4 Move from the strip', null, 'no dialog')
  await start(); const listed = await until(async () => (await js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`)).some(([p, h]) => p === L(W, 'cw') && /wsl/.test(h)), 60000); verdict('4a the project is on the host', !!listed); if (!listed) return
  await q.leaveSettings(); await openIt(L(W, 'cw')); await q.sleep(5000); const there = await chatTab(); log('chat tab ' + there); if (!/^clicked/.test(there)) { await q.shot('moved-workspace'); log('its row under the moved chats ' + JSON.stringify(await step('open the old chat', () => q.openMoved('cw'), 900))) } await q.sleep(6000); await q.shot('chat-moved'); const moved = await view('KEPT turn-1 edit-12'), hist = await view('edit-2')
  verdict('4b the existing chat opens after the move with its history', hist.typedOnPage, hist); verdict('4c the kept message is still there', typedKept && kept.typedOnPage ? moved.typedOnPage : null, moved)
  m = mark(); const inField = moved.composer?.includes('KEPT turn-1 edit-12')
  // the kept text itself is sent, never typed again; a kept bubble has its own button
  log('send the kept message ' + await q.click(q.rect(inField ? `(()=>{let c=composer();for(let i=0;i<10&&c;i++){c=c.parentElement;const b=[...c.querySelectorAll('button')].find(b=>/^Send/.test(b.getAttribute('aria-label')||'')&&!b.disabled);if(b)return b}})()` : `(()=>{let e=[...document.querySelectorAll('*')].filter(e=>e.getClientRects().length&&!e.children.length&&e.textContent.includes('KEPT turn-1 edit-12')).at(-1);for(let i=0;i<9&&e;i++){e=e.parentElement;if(!e||/Could not load files/.test(e.innerText))return null;const b=[...e.querySelectorAll('button')].filter(b=>b.getClientRects().length&&/^(Retry|Send again|Resend|Try again)/.test(b.innerText.trim()||b.getAttribute('aria-label')||''));if(b.length)return b.at(-1)}return null})()`))); await q.sleep(12000); await q.shot('kept-sent'); s = since(m)
  verdict('4d the kept message can be sent and is answered', moved.typedOnPage ? answered(both(m), 'edit-12') : null, s); const go = await step('next message', () => q.say('turn-1 edit-4', 10000), 700); s = since(m); verdict('4e the old chat works again and has its memory', answered(both(m), 'edit-4') && !go?.refusal, [go, s]); log('AGENTS old chat, with their parents ' + tree()); log('chats kept on this computer ' + JSON.stringify(await js(`return {tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label,t.executionHostId??t.hostId??null]),worktree:g().activeWorktreeId}`)))
  log('host workspace in front ' + JSON.stringify(await openIt(L(W, 'cw')))); await q.sleep(3000); m = mark(); await chat('turn-1 edit-9'); await q.sleep(5000); await q.shot('host-chat'); log('AGENTS with the new chat ' + tree()); s = since(m); verdict('5b a new chat on the WSL host starts', answered(s.linux, 'edit-9'), s)
}
/** two more places where a new chat is refused before it exists: a project set to run in WSL and a folder workspace; plus who stays in charge of the text */
async function offlineKinds() {
  await begin(TAG, W, ['cw', 'cx'], async () => install()); const x = await add(X), p = await add(P); if (!x?.id || !p?.id) setup('a project was not added')
  await js(`await g().updateProject('repo:'+A.x,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateProject('repo:'+A.p,{localWindowsRuntimePreference:{kind:'windows-host'}});await zz(1500);return 1`, { x: x.id, p: p.id }); root(`mkdir -p /home/u/${W}/fw && chown u /home/u/${W}/fw`)
  const folder = await js(`await g().createProjectGroup('grp','local');await zz(1500);const grp=g().projectGroups.find(x=>x.name==='grp');const f=await window.api.folderWorkspaces.create({projectGroupId:grp.id,name:'fwx',folderPath:A.f}).catch(e=>String(e.message));await zz(3000);return f`, { f: U(W, 'fw') }); const fid = folder?.folderWorkspace?.id ?? folder?.id; log('folder workspace ' + JSON.stringify(folder).slice(0, 600))
  await js(`await g().updateSettings({experimentalWslHosts:true});await zz(2000);return 1`); await step('quit', () => q.quitApp()); asPrerelease(); await step('start, projects offline', () => q.startApp(TAG, OFFLINE)); await q.sleep(8000); q.hold('qarun')
  if (!(await js('return g().wslBridgeOffline===true'))) setup('the app does not report the bridge as offline')
  const count = () => js(`return Object.values(g().unifiedTabsByWorktree).flat().filter(t=>t.contentType==='agent-session').length`)
  const page = () => js(`const v=e=>e.getClientRects().length;return {offline:[...new Set(document.body.innerText.split('\\n').filter(x=>/offline|no longer opens/i.test(x)))].slice(0,6),move:[...document.querySelectorAll('button')].filter(v).map(b=>b.innerText.trim()).filter(t=>/^(Move|Run on|Retry|Try again)/.test(t)),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,400)),card:document.querySelector('[data-agent-launch-card]')?.innerText.replace(/\\n+/g,' | ').slice(0,500)??null,tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label])}`)
  async function direct2(name) { const m = mark(), n = await count(), a = await direct('KIND turn-1 edit-30'); await q.sleep(12000); const s = since(m); await q.shot(`kind-${name}-rpc`); verdict(`${name}, asked for over RPC: no agent, no chat, offline reason`, !both(m).length && await count() === n && /wslOffline|opened from Windows are offline/.test(JSON.stringify(a)), { answer: a, s, page: await page() }) }
  await select(X); await q.shot('kind-wsl'); await direct2('project set to WSL')
  { // the window: the card is opened while the project still runs on Windows, then the setting changes, as when another window changes it
    await js(`await g().updateProject('repo:'+A.x,{localWindowsRuntimePreference:{kind:'windows-host'}});await zz(3000);return 1`, { x: x.id }); const m = mark(), n = await count()
    log('card ' + JSON.stringify(await js(`const B=[...document.querySelectorAll('button[aria-label="New tab"]')].find(e=>e.getClientRects().length);if(!B)return 'NO BUTTON';const r=B.getBoundingClientRect();return [r.x,r.y]`))); await q.click(q.rect(`document.querySelector('button[aria-label="New tab"]')`)); await q.sleep(1500); await q.click(`const e=[...document.querySelectorAll('*')].find(b=>b.children.length<4&&b.innerText&&b.innerText.trim()==='Claude'&&b.closest('[role=menu],[role=dialog],[role=listbox],[data-radix-popper-content-wrapper]')&&b.offsetParent);if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width-12,r.y+r.height/2]`); await q.sleep(2500)
    const pressed = await js(`const c=document.querySelector('[data-agent-launch-card]');if(!c)return 'NO CARD';const e=c.querySelector('[contenteditable=true]');e.focus();document.execCommand('insertText',false,'PANE turn-1 edit-31');await zz(700);await window.api.projects?.update?.({projectId:'repo:'+A.x,updates:{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}}}).catch(()=>0);const b=[...c.querySelectorAll('button')].find(b=>/^(Launch )?[Cc]hat/.test(b.innerText.trim()));if(!b)return 'NO CHAT BUTTON '+c.innerText;b.click();await zz(9000);return 'pressed'`, { x: x.id }); await q.sleep(4000); await q.shot('kind-wsl-pane'); const now = await page(); log(`RESULT project set to WSL while the card was open: ${pressed}; chats ${n} -> ${await count()}; agents ${JSON.stringify(since(m))}; page ${JSON.stringify(now)}`)
    verdict('project set to WSL, in the window: the sentence with a Move button', pressed === 'pressed' ? now.offline.length > 0 && now.move.some((t) => /^(Move|Run on)/.test(t)) && !both(m).length : null, now); await q.esc() }
  if (!fid) verdict('folder workspace', null, folder)
  else { await js(`g().setActiveView('terminal');const id=(g().folderWorkspaces||[]).find(f=>f.id===A.fid||f.name==='fwx')?.id;g().setActiveWorktree('folder:'+id);await zz(6000);return g().activeWorktreeId`, { fid }).then((v) => log('folder workspace in front ' + v)); await q.shot('kind-folder'); await direct2('folder workspace'); const m = mark(), n = await count(), f = JSON.stringify(await chat('FOLDER turn-1 edit-32')); await q.sleep(5000); await q.shot('kind-folder-window'); const now = await page(); verdict('folder workspace, in the window: no agent, the sentence is shown', /NOCARD|NOCHAT/.test(f) ? null : !both(m).length && now.offline.length > 0, { chats: [n, await count()], now, f: f.slice(-300) }) }
}
export async function kinds() { await cases(['new chats in the other kinds of offline project', offlineKinds]) }
export async function run() { await cases(['chats in an offline project', offlineChats]) }
