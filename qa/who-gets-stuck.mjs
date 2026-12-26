// Which ways lead to a terminal that does not take keys: host added by the real dialog or by the direct call (new profile, used distro), ordinary restarts, an update. Real keys only, nothing sent past the window. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { hostProject, answers, onlyRealKeys, connection, ready, keys, terminal } from './bridge-drop.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 1200) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun'), OLDROOT = 'D:\\a\\v322', NEWROOT = q.root
const envs = () => js(`return (g().runtimeEnvironments??[]).map(e=>e.id)`).catch(String), all = []; let started = 0
const note = async (t) => log(`HOST LIST IN THE WINDOW ${t}, ${Date.now() - started} ms after the app was up: ${short(await envs())}`)
const press = async (sel) => { let c; for (let i = 0; i < 20; i++) { c = await q.click(q.rect(sel)); if (/clicked/.test(String(c))) break; await sleep(400) } return c }
const WAITS = ['gone']; let dialogs = 0
/** from before the choice until the distro list is gone, every 250 ms: is it still there, does its fade run, does the window paint */
const watchList = () => js(`const L=()=>document.querySelector('[data-slot=select-content]');window.__li=[];let f=0,go=true;const raf=()=>{f++;if(go)requestAnimationFrame(raf)};requestAnimationFrame(raf);const t0=performance.now(),iv=setInterval(()=>{const l=L(),t=Math.round(performance.now()-t0);window.__li.push([Date.now(),document.visibilityState,l?l.getAttribute('data-state'):'gone',l?l.getAnimations().map(a=>[a.playState,Math.round(a.currentTime??-1)]):[],f]);f=0;if((!l&&t>3000)||t>40000){go=false;clearInterval(iv)}},250);return 1`)
const FACTS = `const tell=e=>e?.tagName?[e.tagName.toLowerCase(),(e.getAttribute('role')||''),(e.innerText||'').trim().replace(/\\n+/g,' ').slice(0,50),e.id||''].join('|'):String(e?.nodeName||e);const facts=(b)=>{const r=b?.getBoundingClientRect();return {button:tell(b),sameNode:b===window.__add,firstNodeStillThere:!!window.__add?.isConnected,disabled:b?.disabled,ariaDisabled:b?.getAttribute('aria-disabled')??null,box:r&&[r.x,r.y,r.width,r.height].map(Math.round),atItsCentre:r&&tell(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),pointerEvents:[getComputedStyle(document.body).pointerEvents,b&&getComputedStyle(b).pointerEvents],openLists:document.querySelectorAll('[role=listbox]').length,focus:tell(document.activeElement),windowFocus:document.hasFocus(),dialog:[...document.querySelectorAll('[role=dialog]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))}};`
/** what the page sees of the press: every mouse event with its target, the button before and after */
const watchClicks = async (sel) => log('before the first press ' + short(await js(`${FACTS}window.__add=${sel};window.__ev=[];if(!window.__evOn){window.__evOn=1;for(const n of ['pointerdown','mousedown','pointerup','mouseup','click','pointercancel','focusin'])window.addEventListener(n,e=>{const x={n,t:Math.round(performance.now()),at:[e.clientX,e.clientY],target:tell(e.target),inButton:!!window.__add?.contains(e.target),fromPoint:e.clientX===undefined?null:tell(document.elementFromPoint(e.clientX,e.clientY)),disabled:window.__add?.disabled};window.__ev.push(x);setTimeout(()=>{x.prevented=e.defaultPrevented},0)},true)}return facts(window.__add)`), 3000))
const clicksSeen = (sel) => js(`${FACTS}return {events:window.__ev.slice(),after:facts(${sel})}`)
/** Settings, Add WSL distro, choose, Add: clicks only */
export async function byDialog() {
  await js(`await g().updateSettings({experimentalWslHosts:true});await zz(1500);g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(1500);return 1`)
  const o = [await press(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Add WSL distro$/.test(b.innerText.trim())&&!b.disabled)`), await press(`document.querySelector('#add-wsl-distro:not([disabled])')`), (await watchList(), await press(`[...document.querySelectorAll('[role=option]')].find(e=>/^qarun/.test(e.innerText.trim()))`))]; const chosen = Date.now(), how = WAITS[dialogs++ % WAITS.length]; if (how === 'gone') { for (let i = 0; i < 160 && !await js(`return !document.querySelector('[data-slot=select-content]')`); i++) await sleep(250) } else await sleep(how); const wait = Date.now() - chosen
  const t = Date.now(), add = `[...document.querySelectorAll('[role=dialog] button')].filter(b=>/^Add( |$)/.test(b.innerText.trim())&&!b.disabled).pop()`; await watchClicks(add); await q.shot(`add-${dialogs}-before`); for (let k = 0; k < 10; k++) { const c = await q.click(q.rect(add)); if (!k) { await sleep(200); await q.shot(`add-${dialogs}-after`); const pressed = Date.now(); await sleep(300); log(`the distro list after the choice [ms after the choice, page, list, animations, frames since the last reading] ${short((await js('return window.__li')).map(([t, ...r]) => [t - chosen, ...r]), 5000)}`); log(`(${how === 'gone' ? 'waited until the list was gone' : 'fixed wait'}, pressed ${pressed - chosen} ms after the choice)`); log(`RESULT first press on Add host, ${wait} ms after the distro was chosen: ${c} ${short(await clicksSeen(add), 6000)}`) } if (!/clicked/.test(String(c))) break; o.push(c); await sleep(2500); if (k) log(`press ${k + 1} on Add host was needed, ${Date.now() - t} ms`) }
  if (!await ready(120)) { await q.shot('dialog-failed'); throw new Error('SETUP: the dialog did not add the host ' + short(o)) } const ms = Date.now() - t; await js(`for(let i=0;i<40&&document.querySelector('#add-wsl-distro');i++)await zz(250);return 1`); await q.leaveSettings(); return { ms, clicks: o }
}
const newTab = async () => { const W = await q.win(); await W.press('t', 84, 2); W.close(); await sleep(6000) }
/** the terminal on screen now, then a new one beside it */
async function check(name) {
  let on = true; const every = (async () => { while (on) { await note('while typing'); await sleep(5000) } })(), t = Date.now() - started, a = await answers(1); on = false; await every; await connection(`${name}, after typing`); await q.shot(name.replace(/\W+/g, '-')); let later = null
  if (!a) { await sleep(60000); await q.shot(`${name.replace(/\W+/g, '-')}-60s-later`); later = await answers(1) }
  await newTab(); const b = await answers(1); all.push([name, a, b]); log(`RESULT ${name}: typing began ${t} ms after the app was up; the terminal answers ${a}${later === null ? '' : `, a minute later ${later}`}; a new terminal answers ${b}`)
}
const close = async () => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(4000) }
const start = async (tag) => { const r = await step('start app again', () => q.startApp(tag, OFF)); started = Date.now(); if (!/page up/.test(String(r))) throw new Error('SETUP: Orca did not start') }
const hook = (add) => ({ add: () => { started = Date.now(); return add() }, note })
const cases = {
  /** new profiles on a distro whose server an earlier Orca used */
  async added(tag, w, how, n) {
    await hostProject(tag, w); if (!await answers()) throw new Error('SETUP: the first terminal does not answer')
    for (let i = 1; i <= n; i++) { await close(); q.hold('qarun'); await hostProject(`${tag}n${i}`, `${w}n${i}`, hook(how === 'dialog' ? byDialog : () => q.addHost('qarun'))); await check(`new profile ${i}, host added by ${how === 'dialog' ? 'the dialog' : 'a direct call'}`) }
  },
  async restarts(tag, w, quits, kills, stops) {
    await hostProject(tag, w); if (!await answers()) throw new Error('SETUP: the first terminal does not answer')
    for (let i = 1; i <= quits; i++) { await close(); q.hold('qarun'); await start(tag); await check(`restart after a normal quit ${i}`) }
    for (let i = 1; i <= kills; i++) { log('ended by force ' + String(await q.killApp()).slice(0, 80)); await sleep(5000); q.hold('qarun'); await start(tag); await check(`restart after a forced end ${i}`) }
    for (let i = 1; i <= stops; i++) {
      await close(); for (let k = 0; k < 4; k++) { await step('stop the distro, 20 s', () => q.stopDistro('qarun')); if (!up()) break } if (up()) throw new Error('SETUP: the distro does not stay stopped')
      await start(tag); await sleep(5000); log(`distro running before Start ${up()}`); await q.shot(`stopped-${i}`); const c = await press(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/^Start$/.test(b.innerText.trim())).sort((a,b)=>a.getBoundingClientRect().x-b.getBoundingClientRect().x)[0]`), t = Date.now(); log('Start ' + c); if (!/clicked/.test(String(c))) { log(`SETUP: no Start button in stop ${i}`); continue }
      let ran = null, gone = null; while (Date.now() - t < 60000 && (ran === null || gone === null)) { if (ran === null && up()) ran = Date.now() - t; if (!await js(`return /is stopped|Connecting to/.test([...document.querySelectorAll('.xterm')].map(e=>e.closest('[data-pane-id],[data-leaf-id]')?.innerText??e.parentElement?.parentElement?.parentElement?.innerText??'').join(' '))||[...document.querySelectorAll('button')].some(b=>b.offsetParent&&/^Start$/.test(b.innerText.trim()))`)) gone ??= Date.now() - t; await sleep(300) }
      log(`RESULT stopped ${i}: after Start the distro ran at ${ran} ms, the card was gone at ${gone} ms`); await check(`distro stopped, Start pressed ${i}`)
    }
  },
  /** new profile on a used distro, project under \\\\wsl.localhost, then an automatic move; keys in the moved project's terminal right after the reload */
  async automove(tag, w, n) {
    await hostProject(tag, w); if (!await answers()) throw new Error('SETUP: the first terminal does not answer'); asPrerelease()
    for (let i = 1; i <= n; i++) {
      await close(); q.hold('qarun'); const t = `${tag}m${i}`, d = `${w}m${i}`, P = `\\\\wsl.localhost\\qarun\\home\\u\\${d}\\cw`, L = `/home/u/${d}/cw`; log(q.guest('qarun', 'guest-811.sh', d, 'unused' + d, '', '')); await step('start app', () => q.startApp(t, OFF)); await step('settings', q.basics)
      await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P })); await step('open it', () => openIt(P)); log('terminal before ' + short(await terminal())); const before = await answers(1); await step('add host by the dialog', byDialog, 300); await sleep(3000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(3000); q.hold('qarun')
      await step('start, automatic moves on', () => q.startApp(t, { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); const t0 = Date.now(); started = t0; let moved = false; const ids = []; const see = async (n) => { const e = short(await Promise.race([js(`return {ids:(g().runtimeEnvironments??[]).map(e=>e.id),terminals:document.querySelectorAll('.xterm').length,active:g().activeWorktreeId?.replace(/^.*?::/,'')}`).catch(() => 'NO ANSWER'), sleep(3000)])); if (e !== ids.at(-1)?.[1]) ids.push([Date.now() - t0, e, n]) }
      while (Date.now() - t0 < 420000 && !moved) { moved = await Promise.race([js(`return Object.values(g().worktreesByRepo).flat().some(x=>x.path===A.l)`, { l: L }).catch(() => false), sleep(4000).then(() => false)]) === true; await see('waiting'); await sleep(200) } const at = Date.now() - t0; if (!moved) { log(`RESULT automatic move ${i}: NOT MOVED in ${at} ms, no typing; ${short(ids, 3000)}`); await q.shot(`automove-${i}-not-moved`); continue }
      if ((await js(`return g().activeWorktreeId?.endsWith(A.l)`, { l: L }).catch(() => null)) !== true) log('open the moved project ' + short(await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.l);g().setActiveView('terminal');g().setActiveWorktree(w.id);return w.id`, { l: L }))); for (let k = 0; k < 100 && !await js(`return !![...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)`).catch(() => false); k++) { await see('no terminal yet'); await sleep(100) } await see('terminal on screen'); log(`RESULT automatic move ${i}: moved after ${at} ms, terminal on screen ${Date.now() - t0} ms; terminal answered before the move ${before}; window's host ids over time [ms, state] ${short(ids, 3500)}`); await check(`right after automatic move ${i}`); log('after typing ' + short(await envs()))
    }
  },
  /** after Start: when is the host ready, and from which typed line on does the shell get them. Each line makes a file, whose time says when it arrived */
  async gap(tag, w, n) {
    await hostProject(tag, w); if (!await answers()) throw new Error('SETUP: the first terminal does not answer')
    for (let i = 1; i <= n; i++) {
      await close(); for (let k = 0; k < 4; k++) { await step('stop the distro, 20 s', () => q.stopDistro('qarun')); if (!up()) break } if (up()) throw new Error('SETUP: the distro does not stay stopped')
      await start(tag); await sleep(5000); const startButton = `[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/^Start$/.test(b.innerText.trim())).sort((a,b)=>a.getBoundingClientRect().x-b.getBoundingClientRect().x)[0]`, c = await press(startButton), t = Date.now(); if (!/clicked/.test(String(c))) { log(`SETUP: no Start button in try ${i}`); await q.shot(`gap-${i}-no-start`); continue }
      let on = true, readyAt = null; const states = [], poll = (async () => { while (on) { const h = short(await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state).join()`).catch(String)); if (h !== states.at(-1)?.[1]) states.push([Date.now() - t, h]); if (/ready/.test(h)) readyAt ??= Date.now() - t; await sleep(100) } })()
      while (Date.now() - t < 90000 && await js(`return !!${startButton}||!document.querySelector('.xterm')?.offsetParent`)) await sleep(150); const cardGone = Date.now() - t; await terminal(); const typed = [], W = await q.win(), enter = async () => { const e = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }; await W.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...e }); await W.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }) }
      for (let k = 1; k <= 60 && (readyAt === null || Date.now() - t - readyAt < 30000) && Date.now() - t < 120000; k++) { const name = `q${i}x${String(k).padStart(2, '0')}`, b = Date.now() - t; await keys(`touch ${name}`); await enter(); typed.push([name, b, Date.now() - t]); await sleep(400) }
      W.close(); await sleep(4000); on = false; await poll; await q.shot(`gap-${i}`); const files = Object.fromEntries(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ~/${w}/cw && stat -c '%n %.3Y' q${i}x* 2>/dev/null`).split('\n').map((l) => l.trim().split(' ')).filter((l) => l.length === 2).map(([f, s]) => [f, Math.round(Number(s) * 1000) - t])), lost = typed.filter(([f]) => !(f in files))
      log(`RESULT gap ${i}, ms after Start: host states ${short(states)}, ready ${readyAt}, card gone ${cardGone}; lost ${lost.length} of ${typed.length} lines, the last lost one typed at ${lost.at(-1)?.slice(1) ?? '-'}, the first that arrived typed at ${typed.find(([f]) => f in files)?.slice(1) ?? '-'}`); log('[line, typing began, Enter, file made] ' + short(typed.map(([f, a, b]) => [f, a, b, files[f] ?? 'LOST']), 6000)); log('files not typed that way ' + short(Object.keys(files).filter((f) => !typed.some(([n]) => n === f))))
    }
  },
  /** the released v1.4.323 first, then this build on the same profile; the distro keeps running */
  async update(tag, w, n) {
    for (let i = 1; i <= n; i++) {
      q.setRoot(OLDROOT); const t = `${tag}u${i}`, made = await hostProject(t, `${w}u${i}`, hook(byDialog)); log(`v1.4.323 terminal answers ${await answers()} ${short(made)}`); await close(); q.hold('qarun')
      q.setRoot(NEWROOT); await start(t); await check(`update ${i}, first start of the new build`); await close(); q.hold('qarun'); await start(t); await check(`update ${i}, second start of the new build`); await close(); q.hold('qarun')
    }
  }
}
export async function run(...list) { app(); onlyRealKeys(); let i = 0; for (const [n, ...a] of list) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n} ${a}`); try { await cases[n]('gs' + id, 'g' + id, ...a) } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } try { await q.killApp() } catch {} } log(`RESULT all [name, terminal, new terminal]: ${short(all, 4000)}`); process.exit(0) }
