// Last release round: from v1.4.323 with projects opened from Windows, a chat with a typed unsent message, terminals and unsaved files. Stand-in agents only
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { back, look, make, update, use, NEW, OLD } from './from-323.mjs'
import { cases, verdict } from './mv.mjs'
import { install, root } from './offline-chats.mjs'
import { record } from './settle.mjs'
import * as u from './update-323-auto.mjs'
const { step, log, js, sleep } = q, { TAG, W, P, short, up } = u, off = { ORCA_WSL_MOVE_AUTO: '0' }
const CHAT = `\\\\wsl.localhost\\qarun\\home\\u\\${W}\\grp\\in`, CHATL = `/home/u/${W}/grp/in`, UNSENT = 'UNSENT turn-1 edit-30'
const name = (t) => t.replace(/\W+/g, '-')
const turns = () => { let w = []; try { w = q.agentLogAll() } catch {} return { linux: root('cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null').trim().split('\n').filter(Boolean), windows: w.filter((x) => x && !/rate-limit-pty-cwd/.test(x)) } }
// reading the distro's log would start a stopped distro, so only the Windows side is read then
const mark = (linux) => { const t = linux ? turns() : { linux: [], windows: (() => { try { return q.agentLogAll().filter((x) => x && !/rate-limit-pty-cwd/.test(x)) } catch { return [] } })() }; return { l: t.linux.length, w: t.windows.length } }
/** the agent history of the moved host: one saved Claude conversation (made up, in Claude's own file format) in the distro has to be listed, by the API and in the History panel's data */
async function listed(t) {
  const id = '5b0c3f7e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', cwd = CHATL, at = new Date().toISOString(), rows = [{ parentUuid: null, isSidechain: false, userType: 'external', cwd, sessionId: id, version: '2.0.0', gitBranch: 'main', type: 'user', message: { role: 'user', content: 'HISTORY-QA question' }, uuid: 'a1111111-1111-4111-8111-111111111111', timestamp: at }, { parentUuid: 'a1111111-1111-4111-8111-111111111111', isSidechain: false, userType: 'external', cwd, sessionId: id, version: '2.0.0', gitBranch: 'main', type: 'assistant', message: { id: 'msg_qa', type: 'message', role: 'assistant', model: 'claude-qa', content: [{ type: 'text', text: 'HISTORY-QA answer' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, uuid: 'a2222222-2222-4222-8222-222222222222', timestamp: at }]
  const d = `/home/u/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}`, body = Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n').toString('base64'); log('conversation in the distro ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `mkdir -p '${d}' && echo ${body} | base64 -d > '${d}/${id}.jsonl' && ls -R /home/u/.claude/projects | tail -12`))
  let hit = null, last = null; for (let i = 0; i < 6 && !hit; i++) { last = await js(`const s=await window.api.runtimeEnvironments.list().catch(()=>[]);const hosts=s.map(e=>'runtime:'+encodeURIComponent(e.id??e.environmentId));const o=[];for(const h of hosts){const r=await window.api.aiVault.listSessions({force:true,wake:true,limit:200,executionHostScope:h,requestToken:'qa'+Date.now()}).catch(e=>({error:String(e.message)}));o.push({host:h,error:r.error??null,issues:(r.issues??[]).slice(0,4),sessions:(r.sessions??[]).map(x=>[x.sessionId??x.id,x.title,x.cwd])})}return o`).catch(String); hit = Array.isArray(last) && last.some((h) => h.sessions.some((x) => JSON.stringify(x).includes(id) || JSON.stringify(x).includes('HISTORY-QA'))); if (!hit) await sleep(8000) }
  verdict(`${t}: a saved conversation in the distro is listed for the host`, !!hit, last)
}
const since = (m, linux) => { let w = []; try { w = q.agentLogAll().filter((x) => x && !/rate-limit-pty-cwd/.test(x)) } catch {} return { linux: linux ? turns().linux.slice(m.l).map((x) => x.slice(0, 200)) : [], windows: w.slice(m.w).map((x) => x.slice(0, 200)) } }
const ended = () => log('stand-ins ended ' + q.ps(`Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | ? { $_.ExecutablePath -like '*stand-in*' } | % { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }`).replace(/\s+/g, ' '))
const chatTab = () => q.click(`const t=(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).find(t=>/chat|agent/.test(t.contentType));const e=[...document.querySelectorAll('[data-tab-id],[role=tab]')].find(e=>e.getClientRects().length&&t&&e.innerText.trim().startsWith(t.label.slice(0,12)));if(!e)return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label]).join('/')||'NO TABS';const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`)
const view = () => js(`const b=document.body.innerText,S=[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.getClientRects().length);return {where:(g().activeWorktreeId||'').replace(/^.*?::/,''),tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label]),history:['edit-1','edit-2'].map(x=>b.includes('turn-1 '+x)),composer:composer()?.innerText??null,strip:S?.innerText.replace(/\\n+/g,' | ')??null,refusal:[...new Set(b.split('\\n').map(x=>x.trim()).filter(x=>/opened from Windows are offline|project is offline|are offline/i.test(x)))].slice(0,4),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,200)),tail:b.slice(-300)}`)
/** the chat's project and its typed text, made in v1.4.323; its agents run on Windows, as that build needs for a chat in a project opened from Windows */
async function makeChat() {
  const r = await step('add the chat project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);if(!r)return null;await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'}).catch(()=>{});await g().fetchWorktrees(r.id);await zz(1500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: CHAT })); if (!Array.isArray(r)) throw new Error('SETUP: v1.4.323 did not add the chat project')
  await openIt(CHAT); const m = mark(true); log('new chat ' + short(await q.newChat('turn-1 edit-1'))); log('second message ' + short(await q.say('turn-1 edit-2', 9000))); const s = since(m, true); log('AGENT in v1.4.323 ' + short(s, 1500)); if (![...s.linux, ...s.windows].some((x) => x.includes('edit-2'))) { await q.shot('setup-no-chat'); throw new Error('SETUP: the chat in v1.4.323 does not answer') }
  log('typed, not sent: ' + await js(`const c=composer();c.editor.commands.clearContent();c.editor.commands.insertContent(A.t);await zz(3000);return c.innerText`, { t: UNSENT })); await sleep(6000); await q.shot('v323-chat'); const v = await view(); log('CHAT in v1.4.323 ' + short(v)); if (!v.composer?.includes(UNSENT)) throw new Error('SETUP: the unsent text is not in the composer')
}
/** 60 s of the idle app: CPU and memory by process name, and every process started meanwhile */
function load(t) {
  const r = q.ps(`$c=[Environment]::ProcessorCount;function S{Get-Process | ? { $_.ProcessName -match '^(electron|node|bun|claude|git|wsl|wslhost|wslrelay|wslservice|vmmem|vmmemWSL|vmwp|conhost|OpenConsole|cmd|powershell|orca.*)$' }};$ev=$true;try{Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier qa -ErrorAction Stop}catch{$ev=$false};$a=@{};S|%{$a[$_.Id]=$_.CPU};Start-Sleep 60;$n=S;$out=$n|group ProcessName|%{$x=0;$_.Group|%{$b=$a[$_.Id];$x+=[double]$_.CPU-[double]$b};"$($_.Name) x$($_.Count) cpu=$([math]::Round($x,1))s mem=$([math]::Round(($_.Group|measure WorkingSet64 -Sum).Sum/1MB))MB"};$st=if($ev){(Get-Event -SourceIdentifier qa -ErrorAction SilentlyContinue|%{$_.SourceEventArgs.NewEvent.ProcessName}|group|sort Count -Descending|%{"$($_.Name) x$($_.Count)"}) -join ', '}else{'not readable'};"$($out -join ' ; ') || started in 60 s: $st || cores $c free $([math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1KB))MB"`, 120000)
  log(`LOAD ${t}: ${r.trim().replace(/\s+/g, ' ')}`)
}
async function signs(t, want) {
  const o = {}; for (const by of ['none', 'repo']) { await js(`g().setGroupBy?.(A.by);await zz(3000);return 1`, { by }); o[by] = await js(`return [...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].filter(e=>e.getClientRects().length).map(e=>{let p=e;while(p&&!p.innerText?.trim())p=p.parentElement;return (e.getAttribute('aria-label')||'')+' | '+(p?.innerText??'').replace(/\\n+/g,' ').slice(0,80)})`); await q.shot(name(`${t}-sidebar-${by}`)) }
  const n = o.none.length + o.repo.length; verdict(`${t}: offline sign in the sidebar ${want ? 'is there' : 'is gone'}`, want ? o.repo.length > 0 : n === 0, o)
}
async function chatOffline(t, linux = true) {
  await openIt(CHAT); await sleep(3000); log('chat tab ' + await chatTab()); await sleep(5000); const v = await view(); await q.shot(name(`${t}-chat`))
  verdict(`${t}: the chat is open with its history`, v.history.every(Boolean), v); verdict(`${t}: the chat still holds the unsent text`, !!v.composer?.includes(UNSENT), v.composer); verdict(`${t}: the chat's project says it is offline`, !!v.strip || v.refusal.length > 0, [v.strip, v.refusal]); return v
}
/** a chat after the move or online: typed text there, answers with what was said in v1.4.323 */
async function chatAnswers(t, path, onLinux) {
  if (path === CHATL) { const l = await js(`const T=()=>[...document.querySelectorAll('[data-testid=wsl-moved-project]')];if(!T().length){document.querySelector('[data-testid=wsl-moved-toggle]')?.click();await zz(1500)}return T().map(e=>[e.querySelector('.font-semibold')?.innerText,[...e.querySelectorAll('[data-testid=wsl-moved-chat]')].map(x=>x.innerText)])`).catch(String); verdict(`${t}: the chat is listed under Moved to WSL hosts, once`, Array.isArray(l) && l.filter(([p]) => p === 'in').flatMap(([, c]) => c).filter((x) => /turn-1 edit-1/.test(x)).length === 1, l) }
  const o = await openIt(path); await sleep(4000); const c = await chatTab(); log('chat tab ' + c); if (!/^clicked/.test(c)) { await q.shot(name(`${t}-no-chat-tab`)); log('its row under the moved chats ' + short(await q.openMoved('in').catch(String))) } await sleep(6000); const v = await view(); await q.shot(name(`${t}-chat`))
  verdict(`${t}: the chat is there with its history`, !!o?.id && v.history.every(Boolean), v); log(`${t}: found by its ${/^clicked/.test(c) ? 'tab' : 'row under Moved to WSL hosts'}`); verdict(`${t}: the unsent text is in its composer`, !!v.composer?.includes(UNSENT), v.composer)
  const m = mark(true), a = await step('next message', () => q.say('turn-1 edit-4', 15000), 900), s = since(m, true); await q.shot(name(`${t}-chat-answer`)); const b = await js(`return (document.body.innerText.match(/I remember [^\\n]*/g)||[]).slice(-1)[0]??''`)
  verdict(`${t}: the chat answers with its memory`, [...s.linux, ...s.windows].some((x) => x.includes('edit-4')) && /edit-1/.test(b) && /edit-2/.test(b), { remember: b, asked: s, a }); verdict(`${t}: its agent runs in the place it had, once (existing chats stay on this computer)`, [...s.linux, ...s.windows].filter((x) => /PROMPT/.test(x) && x.includes('edit-4')).length === 1, s)
}
async function staysStopped(t, secs) { const t0 = Date.now(); let on = up(); while (!on && Date.now() - t0 < secs * 1000) { await sleep(3000); on = up() } verdict(`${t}: the distro stays stopped for ${secs} s`, !on, on ? `it runs after ${Math.round((Date.now() - t0) / 1000)} s` : 'running: [' + q.running() + ']') }
async function stop() { for (let i = 0; i < 5 && up(); i++) await q.stopDistro('qarun'); if (up()) throw new Error('SETUP: the distro does not stay stopped') }
const all = {
  /** v1.4.323 started again on the same profile: what it keeps itself, and its load */
  async control() { back(TAG); q.hold('qarun'); use(OLD); await step('v1.4.323 again', () => q.startApp(TAG, off)); await sleep(20000); await openIt(CHAT); await sleep(3000); log('chat tab ' + await chatTab()); await sleep(5000); log('CONTROL chat in v1.4.323 after its own restart ' + short(await view())); await q.shot('control-chat'); await openIt(P.distro); await sleep(20000); load('v1.4.323, distro running'); log('CONTROL look ' + short(await look(TAG, W, 'control v1.4.323'), 200)) },
  async update() {
    ended(); back(TAG); const t = 'updated, bridge offline', s = await update(TAG, W, 'offline'); u.mustBe(s.offline === true, s.offline); await signs(t, true); await u.kept(t, s); await u.offlineScreens(t); await chatOffline(t); await openIt(P.distro); await sleep(20000); load('new build, offline, distro running'); await u.windows(t)
    await u.again(t, 'on'); await chatOffline(`${t}, second start`); await u.move(`${t}, Move in the strip`, 'strip-running'); await signs(`${t}, after the Move`, false); await u.windows(`${t}, after the Move`); await chatAnswers(`${t}, after the Move`, CHATL, true)
  },
  async stopped() {
    ended(); back(TAG); const t = 'updated, distro stopped', s = await update(TAG, W, 'stopped'); u.mustBe(s.offline === true, s.offline); await u.kept(t, s); await signs(t, true); await u.offlineScreens(t); await chatOffline(t); await u.windows(t, false); await openIt(P.distro); await staysStopped(t, 210); load('new build, offline, distro stopped')
    verdict(`${t}: still stopped after the load sample`, !up(), q.running()); await u.again(t, 'on'); await staysStopped(`${t}, second start`, 210); await u.move(`${t}, Move from the sign`); await signs(`${t}, after the Move`, false); await chatAnswers(`${t}, after the Move`, CHATL, true)
  },
  /** the chat's own project is moved from its strip, automatic moves off */
  async chatmove() {
    ended(); back(TAG); const t = 'updated offline, the chat project moved from its strip', s = await update(TAG, W, 'offline'); u.mustBe(s.offline === true, s.offline); await chatOffline(t); const S = `[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.getClientRects().length)`
    const names = () => js(`return [...new Set([...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].filter(e=>e.getClientRects().length).map(e=>{let p=e;while(p&&!p.innerText?.trim())p=p.parentElement;return (p?.innerText??'').split('\\n')[0]}))]`); await js(`g().setGroupBy?.('repo');await zz(3000);return 1`); const b0 = await names()
    await openIt(CHAT); await sleep(4000); log('Move in the strip ' + await u.press(`[...((${S})?.querySelectorAll('button')||[])].find(b=>/^Move to qarun host/.test(b.innerText.trim())&&!b.disabled)`)); let pressed = null, done = false, last = ''; const t0 = Date.now()
    while (Date.now() - t0 < 600000) { await sleep(1500); const d = await js(`return {text:[...document.querySelectorAll('[role=dialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ')).join(' || ').slice(0,900),moved:Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.l)}`, { l: CHATL }).catch(() => null); if (!d) continue; if (d.text !== last) { last = d.text; log('DIALOG ' + last) } if (d.moved && Date.now() - t0 > 20000) { done = true; break } if (!pressed && d.text && !/Checking/.test(d.text)) { const c = await u.press(`[...document.querySelectorAll('[role=dialog] button')].find(b=>/^Move( |$)/.test(b.innerText.trim())&&!b.disabled)`, 1); if (/clicked/.test(String(c))) { pressed = c; await q.shot('chatmove-dialog') } } }
    await q.shot('chatmove-result'); verdict(`${t}: moved`, done && !!pressed, Math.round((Date.now() - t0) / 1000)); if (!done) return; await sleep(4000); await u.press(`[...document.querySelectorAll('[role=dialog] button')].find(b=>/^(Done|Close)$/.test(b.innerText.trim()))`, 3); await sleep(6000)
    await js(`g().setGroupBy?.('repo');await zz(3000);return 1`); const b1 = await names(); await q.shot('chatmove-sidebar'); verdict(`${t}: its sign was there and is gone, the other project keeps its own`, b0.includes('in') && !b1.includes('in') && b1.includes('cw'), [b0, b1]); await chatAnswers(t, CHATL, false)
    await openIt(CHATL); await sleep(4000); const m = mark(true); log('new chat on the host ' + short(await q.newChat('turn-1 edit-9'))); await sleep(6000); const n = since(m, true); await q.shot('chatmove-new-chat'); verdict(`${t}: a new chat runs in the distro`, n.linux.some((x) => x.includes('edit-9')) && !n.windows.some((x) => x.includes('edit-9')), n)
    await listed(t)
    const f = await u.file(P.distro, 'distro', t); verdict(`${t}: the project that was not moved is still offline with its text`, f.offline && f.text, f)
  },
  async strip() { ended(); await u.all.stoppedstrip(); const t = 'distro stopped, Move in the strip, afterwards'; await signs(t, false); await chatAnswers(t, CHATL, true) },
  async auto() {
    ended(); await u.all.autoquiet(); const t = "Orca's own move"; await signs(t, false); await chatAnswers(t, CHATL, true)
    await openIt(P.plain); await sleep(5000); log('quit ' + String(await q.quitApp().catch(String)).slice(0, 60)); await sleep(3000); await stop(); const before = record(TAG)
    await step('third start, distro stopped', () => q.startApp(TAG, { ...u.AUTO, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' })); await sleep(10000); await staysStopped(`${t}, third start with the distro stopped`, 210); const s = await look(TAG, W, `${t}, third start`); u.mustBe(s.offline === true, s.offline)
    log('records before ' + short(before, 4000) + ' | after ' + short(record(TAG), 4000)); verdict(`${t}, third start: every text exactly once`, u.KEYS.every((k) => (s.drafts ?? []).filter(([, v]) => String(v).includes(`TEXT${k}${W}`)).length === 1), s.drafts); verdict(`${t}, third start: no second copy of a project`, new Set((s.repos ?? []).map((r) => r[0])).size === (s.repos ?? []).length && !(s.repos ?? []).some((r) => /wsl\.localhost/i.test(r[0])), s.repos)
  },
  async online() {
    ended(); back(TAG); const t = 'updated, bridge online', s = await update(TAG, W, 'online'); u.mustBe(s.offline === false, s.offline); await u.kept(t, s); await signs(t, false)
    for (const k of ['distro', 'worktree']) { const f = await u.file(P[k], k, t); verdict(`${t}: ${k} opens with its text`, f.opened && f.text && !f.offline && !f.broken, f); const x = await u.shell(k, t); verdict(`${t}: ${k}, terminal answers`, x.works, x); verdict(`${t}: ${k}, old terminal lines kept`, x.old, x.tail) }
    await u.windows(t); await chatAnswers(t, CHAT, false); await openIt(P.distro); await sleep(20000); load('new build, online, distro running'); await u.again(t, 'off')
  }
}
export async function run(...names) { app(); try { install() } catch (e) { log('install THREW ' + e.stack) } await make(TAG, W, { never: !!globalThis.NEVER_OPENED, extra: makeChat }); await cases(...names.map((n) => [n, all[n]])) }

export { all, chatAnswers, chatOffline, chatTab, ended, makeChat, mark, name, signs, since, stop, staysStopped, view, CHAT, CHATL, UNSENT }
