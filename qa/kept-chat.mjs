// #99795: Restart as WSL host / Remove… on a WSL host that still has a terminal and a kept chat. Nothing may end before a refusal
import * as q from './lib.mjs'
import { openIt } from './drafts.mjs'
import { answers, terminal } from './bridge-drop.mjs'
import { show, L, verdict } from './mv.mjs'
import { moveRecords } from './released.mjs'
import { HERE } from './setup-hold.mjs'
import * as V from './saved-server.mjs'
const { step, log, js, sleep } = q, { DLG, bash, button, choose, items, mainServer, page, shell } = V, D = 'qarun', J = (x, n = 2500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n)
const status = async () => (await js(`return await window.api.runtimeEnvironments.wslHosts.getStatuses()`).catch(() => null))?.find((h) => h.distro === D) ?? null
const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast]')].filter(e=>e.getClientRects().length&&e.dataset.removed!=='true').map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,900))`).catch(() => null)
const clearToasts = () => js(`for(const e of document.querySelectorAll('[data-sonner-toast] [data-close-button]'))e.click();await zz(700);return 1`).catch(() => 0)
/** the agents in the distro with start time and folder */
const agents = () => bash('u', `for p in $(pgrep -f '^/usr/local/bin/claude'); do echo "$p $(ps -o lstart= -p $p) $(readlink /proc/$p/cwd)"; done`).split('\n').filter(Boolean)
const chatFile = () => bash('u', `find ~/.claude/projects -name '*.jsonl' -exec sha256sum {} \\; 2>/dev/null | cut -c1-12,65-`)
const said = (l) => l.filter((x) => !/qarun added/.test(x.text))
/** after a press: every toast with its first and last time, the shell right after the first one, 30 s and 60 s later */
async function after(t, w, sh, ms = 100000, end = () => false) {
  const t0 = Date.now(), seen = new Map(), marks = []; let first = null, i = 0; const at = () => Math.round((Date.now() - t0) / 100) / 10
  while (Date.now() - t0 < ms) {
    for (const x of (await toasts()) ?? []) { if (!seen.has(x)) { log(`${t} +${at()} s NOTICE ${x}`); await q.shot(`${t}-notice-${seen.size + 1}`.replace(/\W+/g, '-')) } seen.set(x, { from: seen.get(x)?.from ?? at(), to: at() }) }
    if (first === null && [...seen.keys()].some((x) => !/qarun added/.test(x))) { first = Date.now(); log(`${t} +${at()} s first notice`) }
    if (first !== null && i < 3 && Date.now() - first >= [0, 30000, 60000][i]) { const s = shell(w); marks.push([['at once', '30 s', '60 s'][i], s === sh, s.slice(0, 40)]); log(`${t} +${at()} s SHELL ${['at once', '30 s later', '60 s later'][i]}: ${s === sh ? 'same' : 'DIFFERENT'} ${s}`); i++; if (i === 3) break }
    if (await end()) { log(`${t} +${at()} s reached`); break } await sleep(250)
  }
  const o = { notices: [...seen].map(([text, v]) => ({ text, ...v })), marks, seconds: at() }; log(`${t} RESULT ${J(o, 4000)}`); return o
}
const REFUSED = /Nothing was ended: this host still has 1 open chat\. Close it first, then try again\. Closed chats stay in history\./
/** the Restart dialog, opened without needless waiting; confirm is a press of its own */
async function restartDialog(t) { await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});for(let i=0;i<40&&![...document.querySelectorAll('button')].some(b=>b.getClientRects().length&&!b.disabled&&/^Restart as WSL host$/.test(b.innerText.trim()));i++)await zz(100);return 1`); const c = await button('/^Restart as WSL host$/'); await sleep(700); log(`${t}: Restart as WSL host ${c}; text ${J(await js(`return (${DLG})?.innerText.replace(/\\s*\\n+\\s*/g,' | ')??null`))}`); return c }
const confirmRestart = async (t) => { const c = await button('/^End terminals and restart$/'); log(`${t}: CONFIRM ${c}`); return c }
async function removeDialog(t) {
  await page('wsl-hosts'); await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&(b.getAttribute('aria-label')||'').startsWith('More actions for ${D}'))`)).catch(String); await sleep(1200); log(`${t}: menu ${J(await items())}; Remove… ${await choose('/^Remove…$/')}`); await sleep(2500); log(`${t}: text ${J(await js(`const d=${DLG};return d?[d.innerText.replace(/\\s*\\n+\\s*/g,' | '),[...d.querySelectorAll('button')].map(b=>b.innerText.trim())]:null`))}`); await q.shot(`${t}-dialog`.replace(/\W+/g, '-'))
}
const confirmRemove = async (t) => { const c = await q.click(q.rect(`[...(${DLG})?.querySelectorAll('button')||[]].filter(b=>/^Remove/.test(b.innerText.trim())&&!b.disabled).pop()`)).catch(String); log(`${t}: CONFIRM ${c}`); return c }
const serverChat = (w) => js(`const k=Object.keys(g().unifiedTabsByWorktree).find(k=>k.endsWith(A.p));return (g().unifiedTabsByWorktree[k]||[]).filter(t=>t.contentType==='agent-session').map(t=>t.id)`, { p: L(w, 'sv') })
/** the chat's own × in the tab strip, a real click */
async function closeByX(w) {
  await openIt(L(w, 'sv')); await sleep(1500); const [id] = await serverChat(w); if (!id) return 'NO CHAT TAB'; const find = `[...document.querySelectorAll('[data-tab-id]')].find(e=>e.dataset.tabId===${JSON.stringify(id)}&&e.getClientRects().length)`; await q.hover(q.rect(find)).catch(String); await sleep(500)
  const c = await q.click(q.rect(`${find}?.querySelector('[data-tab-close-button],button[aria-label^="Close"]')`)).catch(String); log(`chat tab × ${c}`); await sleep(300); const d = await js(`return (${DLG})?.innerText.replace(/\\s*\\n+\\s*/g,' | ')??null`); if (d) log(`asks ${d}; ` + await button('/^(Close|Close tab|Close chat|End)/')); return c
}
const closeNow = async (w) => { const l = await serverChat(w); await js(`for(const id of A.l)g().closeUnifiedTab(id,{recordClose:'user'});return 1`, { l }); log(`chat tab closed in the store, ${l.length}`); return l.length }
/** the terminal still takes input, in the same shell */
async function sameShell(w) { await q.leaveSettings().catch(() => ''); await openIt(L(w, 'sv')); await terminal(); const a = await answers().catch(String); await q.type(`echo $$ > ~/${w}/shell2`); const k = await q.win(); await k.press('Enter', 13); k.close(); await sleep(2500); const o = { answers: a, same: bash('u', `cmp ~/${w}/shellpid ~/${w}/shell2 && echo same`) === 'same' }; log('terminal ' + J(o)); return o }
async function forgetAdd(w, box) {
  log('sshd ended ' + bash('root', `pkill -f 'sshd.*2222'; pkill -f 'sshd: u'; pkill -x sshd; pkill -x sshd-session; sleep 2; pgrep -af sshd || echo none`)); let x; for (const t0 = Date.now(); Date.now() - t0 < 420000; await sleep(10000)) { x = await V.menu(box); if (x.items.some((i) => /^Forget/.test(i))) break; await q.esc() }
  log('Forget ' + await choose('/^Forget/')); await sleep(2000); log('confirm ' + await button('/^Forget on this desktop$/')); await sleep(12000); const a = await V.addByHand('add'), h = a.hosts?.find((y) => y.distro === D); if (h?.deferredUpdate?.code !== 'orcad_not_started_as_wsl_host') throw new Error('SETUP: not a host with an SSH-started server ' + J(a)); log('host ' + J(h)); await q.leaveSettings().catch(() => ''); await sleep(12000); await openIt(L(w, 'sv')); await sleep(6000); await show('added'); await clearToasts(); return shell(w)
}
const settled = async (s = 90) => { let h; for (let i = 0; i < s; i++) { h = await status(); if (h?.state === 'ready' && !h.deferredUpdate) break; await sleep(1000) } return h }
/** opens the kept chat from the history and goes on with it on the host */
async function resume(t, w) {
  await openIt(L(w, 'sv')); const list = await V.vault(`${t} list`), row = `[...document.querySelectorAll('.ai-vault-session-row')].find(e=>e.offsetParent&&/turn-1 server chat/.test(e.innerText))`; verdict(`${t}: the chat is in the history`, /turn-1 server chat/.test(J(list)), list); await q.hover(q.rect(row)).catch(String); await sleep(800); log('open ' + await q.click(q.rect(`${row}?.querySelector('[data-testid=ai-vault-session-resume]')`)).catch(String)); await sleep(12000)
  const read = () => js(`return document.body.innerText.match(/(turn-\\d [a-z]+ chat|I remember[^\\n]*)/g)?.slice(-8)??[]`), old = await read(); await q.shot(`${t}-opened`.replace(/\W+/g, '-')); verdict(`${t}: its earlier text is there`, /I remember 1: turn-1 server chat/.test(J(old)), old)
  log('goes on ' + J(await q.say('turn-2 server chat', 15000), 900)); const now = await read(), run = agents(); await q.shot(`${t}-went-on`.replace(/\W+/g, '-')); verdict(`${t}: the agent answers and remembers the first turn`, /I remember 2: turn-1 server chat/.test(J(now)), now); verdict(`${t}: it runs in the project's folder on the host`, run.some((x) => x.endsWith(L(w, 'sv'))), run); log('chat files ' + chatFile())
}
const kept = (x, sh) => x.marks.length === 3 && x.marks.every(([, ok]) => ok) && sh !== 'gone'

async function restart(tight) {
  const { tag, w, box } = await V.setup()
  if (!tight) {
    await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold(D); await step('start, card', () => q.startApp(tag, HERE)); await sleep(30000); const [c, x] = await V.card('99372 card Move'), still = await toasts(), end = x.at(-1)?.[1].toasts ?? []; verdict('#99372 the refusal says what to do', /clicked/.test(c) ? /choose Stop… for it and add qarun again/.test(J(x, 9000)) : null, x.flatMap(([, y]) => y.toasts)[0] ?? c); verdict('#99372 it is still there after 20 s', /clicked/.test(c) ? /can’t set up a WSL host in qarun/.test(J([end, still], 9000)) : null, still); await clearToasts(); await sleep(1500); verdict('#99372 it goes when dismissed', !/can’t set up a WSL host/.test(J(await toasts(), 9000)), await toasts())
  }
  const sh = await forgetAdd(w, box), srv = mainServer(), ag = agents(); log(`BEFORE shell ${sh} server ${J(srv)} agents ${J(ag)}`)
  await restartDialog('1 restart'); await confirmRestart('1 restart'); const x = await after('1 restart', w, sh); verdict('1 Restart is refused with the new text', x.notices.some((n) => REFUSED.test(n.text)), said(x.notices)); verdict('1 the terminal keeps running at once, 30 s and 60 s later', kept(x, sh), x.marks); verdict('1 the agent keeps running', J(agents()) === J(ag) && ag.length > 0, [ag, agents()]); const h = await status(); verdict('1 the host is still connected', h?.state === 'ready', h); const s1 = await sameShell(w); verdict('1 the terminal still takes input', s1.same && !/ERR|Error/.test(String(s1.answers)), s1)
  await clearToasts(); const file = chatFile(); let closed, conf
  if (tight) { await restartDialog('2 restart'); closed = Date.now(); await closeNow(w); conf = await confirmRestart('2 restart') } else { await closeByX(w); closed = Date.now(); await restartDialog('2 restart'); conf = await confirmRestart('2 restart') }
  log(`2 the confirm came ${Date.now() - closed} ms after the chat was closed`); const y = await after('2 restart', w, sh, 90000, async () => { const z = await status(); return z?.state === 'ready' && !z.deferredUpdate && !mainServer().includes(srv[0]) }), h2 = await settled(), srv2 = mainServer(); await q.shot('2-restart-end'); verdict('2 Restart straight after closing the chat goes through', h2?.state === 'ready' && !h2.deferredUpdate && srv2.length > 0 && !srv2.includes(srv[0]), { h2, srv, srv2, conf, notices: said(y.notices) }); verdict('2 the terminal ended', shell(w) === 'gone', shell(w)); verdict('2 the chat file is unchanged', file === chatFile(), [file, chatFile()]); if (h2?.deferredUpdate) return
  await q.leaveSettings().catch(() => ''); await step('move', () => q.moveAll(D), 2500); await q.leaveSettings().catch(() => ''); await sleep(10000); log('MOVES ' + moveRecords(tag)); const o = await V.onHost('2 after the move', w); verdict('2 the move works', o.r.br.found && !o.all?.repos?.some(([p]) => /wsl\.localhost/i.test(p)), o.all?.repos); verdict('2 Git in both', ['br', 'sv'].every((k) => o.r[k].git?.includes?.('b.txt')), [o.r.br.git, o.r.sv.git]); await resume('5 resume', w)
}
async function removeSsh(twice) {
  const { w, box } = await V.setup(), sh = await forgetAdd(w, box), ag = agents(), file = chatFile(); log(`BEFORE shell ${sh} agents ${J(ag)}`)
  await removeDialog('3 remove'); await confirmRemove('3 remove'); const x = await after('3 remove', w, sh); verdict('3 Remove is refused with the new text', x.notices.some((n) => REFUSED.test(n.text)), said(x.notices)); verdict('3 the terminal keeps running at once, 30 s and 60 s later', kept(x, sh), x.marks); verdict('3 the agent keeps running', J(agents()) === J(ag) && ag.length > 0, [ag, agents()])
  let h = await status(); const listed = await V.saved(); verdict('3 the host is still listed', listed.some((e) => e.id === 'wsl:' + D), listed); log('host ' + J(h)); await q.shot('3-after'); for (let i = 0; i < 3; i++) { await q.esc(); await sleep(500) }
  if (twice) { await clearToasts(); await removeDialog('3b remove again'); await confirmRemove('3b remove again'); const z = await after('3b remove again', w, sh, 80000); log(`REPORT 3b second Remove with the chat still open: listed ${J(await V.saved())}, shell ${shell(w)}, agents ${J(agents())}, server ${J(mainServer())}, notices ${J(said(z.notices))}`); return }
  if (h?.state !== 'ready') { await page('wsl-hosts'); log('Connect ' + await button('/^Connect$/')); for (let i = 0; i < 60 && (await status())?.state !== 'ready'; i++) await sleep(1000); h = await status() } verdict('3 the host is usable after it', h?.state === 'ready', h); const s1 = await sameShell(w); verdict('3 the terminal still takes input', s1.same && !/ERR|Error/.test(String(s1.answers)), s1)
  await clearToasts(); await removeDialog('4 remove'); const t = Date.now(); await closeNow(w); await confirmRemove('4 remove'); log(`4 the confirm came ${Date.now() - t} ms after the chat was closed`); const y = await after('4 remove', w, sh, 60000, async () => !(await V.saved()).some((e) => e.id === 'wsl:' + D)); await sleep(3000); const l = await V.saved(); verdict('4 Remove straight after closing the chat goes through', !l.some((e) => e.id === 'wsl:' + D), { l, notices: said(y.notices) }); await sleep(4000); verdict('4 terminal and server ended', shell(w) === 'gone' && mainServer().length === 0, [shell(w), mainServer()]); verdict('4 the chat file is unchanged', file === chatFile(), [file, chatFile()])
  await clearToasts(); const a = await V.addByHand('5-add'); verdict('5 the distro can be added again', a.hosts?.some((y2) => y2.distro === D && y2.state === 'ready') ?? false, a.hosts); await q.leaveSettings().catch(() => ''); await sleep(12000); await show('added again'); if ((await openIt(L(w, 'sv')))?.id) await resume('5 resume', w); else verdict('5 the project is back', false, await V.saved())
}
/** the agent ends by itself while its tab stays open */
async function ended() {
  const { w, box } = await V.setup(), sh = await forgetAdd(w, box), ag = agents(), srv = mainServer(); log(`agent ended ${bash('u', `for p in $(pgrep -f '^/usr/local/bin/claude'); do kill $p; done; sleep 6; pgrep -af '^/usr/local/bin/claude' || echo none`)} was ${J(ag)}`); await q.shot('agent-ended'); let ok = false, n = 0
  const go = async (t) => { await clearToasts(); await restartDialog(t); await confirmRestart(t); const x = await after(t, w, sh, 75000, async () => { const z = await status(); return z?.state === 'ready' && !z.deferredUpdate && !mainServer().includes(srv[0]) }), z = await settled(5); log(`REPORT ${t}: ${J({ ready: z?.state, deferred: z?.deferredUpdate?.reason ?? null, notices: said(x.notices), marks: x.marks })}`); return z?.state === 'ready' && !z.deferredUpdate }
  while (!ok && n < 2) ok = await go(`agent ended, tab open, press ${++n}`); verdict('5 a chat whose agent has ended does not block Restart', ok, { presses: n }); if (!ok) { await closeNow(w); verdict('5 it goes through once that tab is closed', await go('agent ended, tab closed'), await status()) } verdict('5 the terminal ended with the restart', shell(w) === 'gone', shell(w)); await q.leaveSettings().catch(() => ''); await sleep(8000); await resume('5 resume', w)
}
/** a server started as a WSL host: its chats don't hold it */
async function normal() {
  const { w } = await V.setup(true), sh = shell(w), file = chatFile(); await openIt(L(w, 'sv')); await sleep(5000); log(`BEFORE shell ${sh} agents ${J(agents())} host ${J(await status())} server ${J(mainServer())}`); await clearToasts()
  const gone = async () => !(await V.saved()).some((e) => e.id === 'wsl:' + D), one = async (t) => { await removeDialog(t); await confirmRemove(t); const x = await after(t, w, sh, 60000, gone); await sleep(6000); await q.shot(`${t}-end`.replace(/\W+/g, '-')); verdict(`${t}: goes through`, await gone(), { left: await V.saved(), notices: said(x.notices), seconds: x.seconds }); verdict(`${t}: terminal, agent and server ended`, shell(w) === 'gone' && !agents().length && !mainServer().length, [shell(w), agents(), mainServer()]) }
  await one('3 terminal and idle chat'); verdict('3 the chat file is still in the distro, unchanged', !!file && file === chatFile(), [file, chatFile()]); await clearToasts()
  const a = await V.addByHand('add-again'); verdict('3 the distro can be added again', a.hosts?.some((y) => y.distro === D && y.state === 'ready') ?? false, a.hosts); await q.leaveSettings().catch(() => ''); await sleep(15000); await show('added again'); const o = await openIt(L(w, 'sv')); log('project ' + J(o)); if (!o?.id) { verdict('3 the project is back', false, o); return } await resume('3 resume', w)
  await closeNow(w); await sleep(8000); await openIt(L(w, 'sv')); await terminal(); await q.type(`echo $$ > ~/${w}/shellpid`); const k = await q.win(); await k.press('Enter', 13); k.close(); await sleep(3000); log(`terminal only: shell ${shell(w)} agents ${J(agents())}`); verdict('4 set-up: a live terminal and no agent', shell(w) !== 'gone' && !agents().length ? true : null, [shell(w), agents()]); await clearToasts(); await one('4 terminal only')
}
/** the plain user's way out of a server saved over SSH, then the old chat goes on on the host */
async function stopWay() {
  const { w, box } = await V.setup(), file = chatFile(); await closeByX(w); await js(`for(const [k,l] of Object.entries(g().tabsByWorktree))if(!/wsl\\.localhost/i.test(k))for(const t of [...(l||[])])g().closeTab(t.id);await zz(3000);return 1`); log(`shell ${shell(w)} agents ${J(agents())}`); await V.menu(box); log('Stop ' + await choose('/^Stop…$/')); await sleep(1500); log('confirm ' + await button('/^Stop and remove server$/')); await sleep(15000); const l = await V.saved(); verdict('Stop… goes through', !l.length, l); if (l.length) return
  const a = await V.addByHand('add'); verdict('the distro is added, no Restart needed', a.hosts?.some((h) => h.distro === D && h.state === 'ready' && !h.deferredUpdate) ?? false, a.hosts); await q.leaveSettings().catch(() => ''); await sleep(12000); await step('move', () => q.moveAll(D), 2500); await q.leaveSettings().catch(() => ''); await sleep(10000); const o = await V.onHost('after the move', w); verdict('both projects are on the host', o.r.br.found && o.r.sv.found && !o.all?.repos?.some(([p]) => /wsl\.localhost/i.test(p)), o.all?.repos); verdict('the chat file is unchanged', !!file && file === chatFile(), [file, chatFile()]); await resume('resume after Stop', w)
}
const CASES = { stop: stopWay,  x: () => restart(false), tight: () => restart(true), remove: () => removeSsh(false), twice: () => removeSsh(true), ended, normal }
export async function run(k) { try { await CASES[k]() } catch (e) { log('CASE THREW ' + e.stack); verdict(`${k} ran to its end`, null, e.message); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) } }
