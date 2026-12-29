// #90836: two saved states that blocked a move for good: the folder around a bare store, and a folder project that was a Git project with a worktree. Real moves through the dialog; then with a terminal running in the skipped folder
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app, cases, file, L, look, off, openDialog, show, start, state, U, verdict } from './mv.mjs'
import { openIt } from './drafts.mjs'
import { linuxAgent } from './paired.mjs'
const { log, js, sleep, step } = q, D = 'qarun', J = (x, n = 1800) => String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, n), G = 'git -c user.name=qa -c user.email=qa@example.invalid'
const bash = (c, u = 'u') => { const r = spawnSync('wsl.exe', ['-d', D, '-u', u, '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 120000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const setup = (why) => { throw new Error('SETUP: ' + why) }
async function add(p) { const r = await step('add ' + p, () => js(`const r=await g().addRepoPath(A.p,'git');if(!r)return 'NO REPO '+document.body.innerText.slice(-300);await zz(1500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().fetchWorktrees(r.id).catch(()=>{});await zz(2500);return {id:r.id,kind:r.kind,wt:(g().worktreesByRepo[r.id]||[]).map(w=>[w.id,w.path])}`, { p })); if (!r?.id) setup('not added ' + p); return r }
/** a file tab, a terminal with a line in it and a chat, all named after the workspace */
const noChat = new Set()
async function fill(path, name) {
  const a = await file(path); if (!a?.id) setup('no workspace ' + path)
  await js(`if(!(g().tabsByWorktree[A.id]||[]).length)g().createTab(A.id);await zz(1500);const t=(g().tabsByWorktree[A.id]||[])[0];g().setActiveTab?.(t.id);await zz(6000);return 1`, { id: a.id })
  const screen = () => js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('\\n')`)
  if (!await screen()) log('terminal tab in front ' + await q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&!/a\\.txt/.test(e.innerText)&&/@|Terminal|bash/i.test(e.innerText))`)))
  for (let i = 0; i < 40 && !/\$\s*$/.test(String(await screen()).trim() + ' '); i++) await sleep(1000)
  await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`); await q.type(`echo MARK-${name}`); const w = await q.win(); await w.press('Enter', 13); w.close(); await sleep(3000)
  const text = String(await screen()).replace(/\s+/g, ' '); if (!text.includes(`MARK-${name}`)) { await q.shot('no-mark-' + name); setup('no terminal text in ' + path + ': ' + text.slice(-300)) }
  let c; for (let i = 0; i < 4; i++) { c = await step('chat ' + name, () => q.newChat(`turn-1 chat-${name}`), 300); if (!/NOCARD|NOCHAT/.test(J(c))) break; await q.esc(); await sleep(4000) } await sleep(4000)
  const tabs = await js(`return (g().unifiedTabsByWorktree[A.id]||[]).map(t=>[t.contentType,t.label])`, { id: a.id }); log(`tabs of ${name} ${J(tabs)}`); if (!tabs.some(([k]) => k === 'agent-session')) { noChat.add(name); await q.shot('no-chat-' + name); log('NO CHAT in ' + path + ', going on without it') } return a.id
}
/** in how many files Orca keeps, on Windows and in the distro, each text is found */
function kept(tag, texts) {
  const files = [], walk = (d) => { let l = []; try { l = readdirSync(d, { withFileTypes: true }) } catch {} for (const e of l) { const f = join(d, e.name); if (e.isDirectory()) { if (!/^(Cache|Code Cache|GPUCache|Crashpad|logs)$/i.test(e.name)) walk(f) } else try { if (statSync(f).size < 2e8) files.push(f) } catch {} } }; walk(join(q.tmp, `home-${tag}`)); walk(join(q.tmp, `ud-${tag}`))
  const bodies = files.map((f) => { try { return readFileSync(f).toString('latin1') } catch { return '' } }), o = {}
  for (const t of texts) o[t] = { windows: bodies.filter((b) => b.includes(t)).length, distro: Number(bash(`cd ~ && grep -rlaF --exclude-dir=node_modules --exclude=.bash_history --exclude-dir=${tag} -- '${t}' . 2>/dev/null | wc -l`)) }
  return o
}
const tabsNow = () => js(`const o={};for(const [k,v] of Object.entries(g().unifiedTabsByWorktree||{}))if(v?.length)o[k.replace(/^.*?::/,'').replace(/\\\\/g,'/').replace(/^\\/\\/wsl[^/]*\\/[^/]+/i,'')]=v.map(t=>t.contentType==='terminal'?'terminal':t.contentType+':'+t.label).sort();return o`)
async function chatShown(path, name) {
  await step('open ' + path, () => openIt(path)); const find = `[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&e.innerText.includes('chat-${name}'))`; let how = 'tab', c = await q.click(q.rect(find)); await sleep(6000)
  const read = () => js(`const b=document.body.innerText;return {asked:b.includes('turn-1 chat-'+A.n),answered:/Finished turn-1/.test(b),cantFind:/can.t find this chat/i.test(b)}`, { n: name })
  let r = await read(); if (!r.answered) { how = 'moved list'; c = await js(`const t=document.querySelector('[data-testid=wsl-moved-toggle]');if(t&&!document.querySelector('[data-testid=wsl-moved-project]')){t.click();await zz(1000)}const e=[...document.querySelectorAll('[data-testid=wsl-moved-chat]')].find(e=>e.innerText.includes('chat-'+A.n));if(!e)return 'not in the moved list';e.click();await zz(6000);return 'clicked'`, { n: name }); r = await read() }
  await q.shot('chat-' + name); return { how, c, ...r }
}
/** where the closed-over saved state on Windows still names the folder: table, key and a piece of the value */
function savedFor(tag, folder) {
  const o = []; for (const f of q.stateFiles(tag).filter((f) => /\.(db|sqlite)$/.test(f))) try { const db = new DatabaseSync(f, { readOnly: true }); for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) for (const row of db.prepare(`select * from "${name}"`).iterate()) for (const [k, v] of Object.entries(row)) { if (typeof v !== 'string') continue; const t = v.replace(/\\+/g, '/'), at = t.search(new RegExp(`/${tag}/${folder}(?![\\w/-])`)); if (at >= 0) o.push(`${name}.${k} ${Object.values(row).filter((x) => typeof x === 'string' && x.length < 90)[0] ?? ''}: ${t.slice(Math.max(0, at - 60), at + 90)}`) } db.close() } catch (e) { o.push(String(e).slice(0, 100)) }
  return [...new Set(o)].slice(0, 25)
}
const logsOf = (tag) => readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}-`)).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split('\n')).filter((l) => /workspace_not_found|pause_failed|wsl.?move/i.test(l)).slice(-25)
const halt = async () => { log('distro ended, so no terminal is left: ' + await q.stopDistro(D)); if (q.running().split(',').includes(D)) setup('the distro does not stop'); q.hold(D) }

/** kind: bare | folder; live: a terminal still runs in the folder the move has to skip */
const one = (kind, live) => async () => {
  const w = `${kind[0]}${live ? 'l' : 'q'}${Date.now().toString(36).slice(-4)}`, T = `${kind === 'bare' ? 'folder around a bare store' : 'folder project that was a Git project'}${live ? ', a terminal runs in the skipped folder' : ''}`, refuse = live || BUILD === 'main'
  // the skipped folder: `app` itself, or the old worktree `app-old`; the other one stays a workspace
  const skipped = kind === 'bare' ? 'app' : 'app-old', other = kind === 'bare' ? 'app/feature' : 'app', names = { [skipped]: `${w}-skipped`, [other]: `${w}-other`, ok: `${w}-ok` }
  app(); q.hold(D); log('claude in the distro removed ' + bash('rm -f /usr/local/bin/claude; command -v claude || echo none', 'root')); log(q.buildAgent()); log(q.guest(D, 'guest-mv.sh', w, 'app', 'ok')); if (kind === 'folder') log(bash(`cd ~/${w}/app && git worktree add -q -b old ../app-old && git worktree list`))
  await step('start app', () => q.startApp(w, off)); await step('settings', q.basics); await js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'}});return 1`)
  const r = await add(U(w, 'app')); await add(U(w, 'ok')); await fill(U(w, 'ok'), names.ok); const oldId = await fill(U(w, skipped), names[skipped])
  log('comment and unsaved text in the skipped folder ' + J(await js(`await g().updateWorktreeMeta(A.id,{comment:'NOTE-'+A.n});const f=(g().openFiles||[]).find(f=>f.worktreeId===A.id);if(!f)return 'NO FILE TAB';g().setEditorDraft(f.id,'DRAFT-'+A.n);g().markFileDirty(f.id,true);await zz(12000);return [f.filePath,g().editorDrafts[f.id]]`, { id: oldId, n: names[skipped] })))
  if (live) { await openIt(U(w, skipped)); await js(`const t=(g().tabsByWorktree[A.id]||[])[0];g().setActiveTab?.(t.id);await zz(4000);const e=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);e?.focus();return !!e`, { id: oldId }); await q.type('sleep 600'); const k = await q.win(); await k.press('Enter', 13); k.close(); await sleep(2000) }
  // `app` becomes a bare store with a .git file and one worktree; the folder's own files stay
  const convert = () => log('bare layout ' + bash(`cd ~/${w}/app && git clone -q --bare . store.git && rm -rf .git && printf 'gitdir: ./store.git\\n' > .git && git worktree add -q -b feature feature && git worktree list && ls -A && cat .git`))
  const toFolder = async () => log('folder project now ' + J(await js(`const r=await g().updateRepo(A.id,{kind:'folder'});await zz(3000);await g().fetchWorktrees(A.id).catch(()=>{});await zz(3000);const x=g().repos.find(r=>r.id===A.id);return {r,kind:x?.kind,wt:(g().worktreesByRepo[A.id]||[]).map(w=>w.path)}`, { id: r.id })))
  if (kind === 'folder') { await fill(U(w, other), names[other]); await toFolder() }
  if (live) { if (kind === 'bare') convert() } else { await sleep(5000); log(await q.quitApp()); await q.killApp().catch(() => ''); await halt(); if (kind === 'bare') convert(); await step('start again', () => q.startApp(w, off)); await sleep(8000) }
  const listed = await js(`await g().fetchWorktrees(A.id).catch(()=>{});await zz(4000);const x=g().repos.find(r=>r.id===A.id);return {kind:x?.kind||'git',wt:(g().worktreesByRepo[A.id]||[]).map(w=>w.path)}`, { id: r.id }); log('LISTED ' + J(listed)); if (listed.wt.some((p) => p.replace(/\\/g, '/').endsWith(`/${w}/${skipped}`))) setup('the skipped folder is still listed')
  if (kind === 'folder' && listed.kind !== 'folder') setup('not a folder project'); if (kind === 'bare') await fill(U(w, other), names[other])
  linuxAgent() // only now: with claude in the distro Orca offers a terminal, not a chat, for a folder opened from Windows
  await step('add host', () => q.addHost(D), 500); await q.leaveSettings(); await sleep(5000)
  const texts = [`NOTE-${names[skipped]}`, `DRAFT-${names[skipped]}`, ...Object.values(names).flatMap((n) => [`MARK-${n}`, `chat-${n}`])], tabs0 = await tabsNow(), kept0 = kept(w, texts), sums0 = q.guest(D, 'guest-sum.sh', w), shells = () => bash(`for p in /proc/[0-9]*; do [ "$(readlink $p/cwd)" = "/home/u/${w}/${skipped}" ] && cat $p/comm; done; true`).split('\n').filter((x) => /sh$/.test(x)).length, ran = shells(), jobs = () => bash(`for p in $(pgrep -x sleep); do [ "$(readlink /proc/$p/cwd)" = "/home/u/${w}/${skipped}" ] && echo $p; done; true`).split('\n').filter(Boolean), job = jobs()
  log('saved under the old id before the move ' + J(savedFor(w, skipped), 4000)); if (live && !job.length) setup('no command runs in the skipped folder')
  log('BEFORE tabs ' + J(tabs0, 3000)); log('BEFORE kept ' + J(kept0)); log('BEFORE files ' + sums0); log(`shells in the skipped folder: ${ran}`); if (live ? !ran : ran) setup(`shells in the skipped folder: ${ran}`)
  await show('before the move'); const d = await openDialog(D); if (!d) setup('no dialog'); if (kind === 'folder' && !savedFor(w, skipped).length) log('NOTE the old worktree id is no longer saved'); await q.shot(`${w}-dialog`); const m0 = Date.now(), res = await start(), took = Date.now() - m0 - 8000; await q.shot(`${w}-result`); await sleep(6000)
  log('APP LOG\n' + logsOf(w).join('\n').slice(0, 5000)); const s = await state(), host = s?.repos?.find?.(([p]) => p === L(w, 'app') || p.replace(/\\/g, '/').endsWith(`/${w}/app`)); log('AFTER ' + J(s, 4000))
  const movedNow = !!host && host[1] !== 'local', reason = /workspace_not_found/.test(logsOf(w).join('\n')) ? 'workspace_not_found' : 'reason not in the log'
  verdict(`${T}: the move is ${refuse ? 'refused' : 'done'}`, host ? movedNow === !refuse : null, { moved: movedNow, host, tookMs: took, reason, shown: res.shown })
  if (live) verdict(`${T}: the command in the terminal still runs, same process`, job.every((p) => jobs().includes(p)), { before: job, after: jobs() })
  await js(`[...document.querySelectorAll('[role=dialog] button')].find(b=>/^(Done|Close|Cancel)$/.test(b.innerText.trim()))?.click();return 1`); await q.leaveSettings(); await sleep(8000)
  const at = movedNow ? L : U, tabs1 = await tabsNow(); log('AFTER tabs ' + J(tabs1, 3000)); const lost = Object.entries(tabs0).flatMap(([k, v]) => v.filter((t) => !(tabs1[k] ?? []).includes(t)).map((t) => `${k} ${t}`)); verdict(`${T}: every tab is still in the window`, !lost.length, lost)
  for (const [folder, n] of [[other, names[other]], ['ok', names.ok]]) { const l = await look(at(w, folder)), all = J(l, 9000); verdict(`${T}: ${folder}: file text and terminal text are shown`, /base/.test(J(l.text)) && all.includes(`MARK-${n}`), { text: l.text, term: l.term }); if (noChat.has(n)) { verdict(`${T}: ${folder}: the chat opens with its text`, null, 'no chat was made'); continue } const c = await chatShown(at(w, folder), n); verdict(`${T}: ${folder}: the chat opens with its text`, c.asked && c.answered && !c.cantFind, c) }
  log('saved under the old id after the move, Windows side ' + J(savedFor(w, skipped), 4000)); log('files in the distro that name it ' + bash(`cd ~ && grep -rlaF --exclude-dir=node_modules --exclude=.bash_history --exclude-dir=${w} -e 'NOTE-${names[skipped]}' -e 'DRAFT-${names[skipped]}' . 2>/dev/null | head -20`)); log('shown for it in the window ' + J(await js(`return {tabs:Object.entries(g().unifiedTabsByWorktree).filter(([k,v])=>v?.length&&k.replace(/\\\\/g,'/').endsWith(A.e)).map(([k,v])=>[k,v.map(t=>t.label)]),drafts:Object.values(g().editorDrafts||{}).filter(d=>String(d).includes('DRAFT-')),movedList:[...document.querySelectorAll('[data-testid=wsl-moved-project]')].map(e=>e.innerText)}`, { e: `/${w}/${skipped}` }), 3000))
  await sleep(5000); const kept1 = kept(w, texts), sums1 = q.guest(D, 'guest-sum.sh', w); log('AFTER kept ' + J(kept1)); const gone = texts.filter((t) => kept0[t].windows + kept0[t].distro > 0 && kept1[t].windows + kept1[t].distro === 0); verdict(`${T}: no saved text is gone from disk, also of the skipped folder`, !gone.length, gone.length ? gone : kept1); verdict(`${T}: the project files are unchanged`, sums0 === sums1, sums0 === sums1 ? '' : sums1)
}
let BUILD = 'pr'
export async function run(build) { BUILD = build; await cases(['bare store', one('bare', false)], ['former Git project', one('folder', false)], ['bare store, terminal running', one('bare', true)], ['former Git project, terminal running', one('folder', true)]) }
