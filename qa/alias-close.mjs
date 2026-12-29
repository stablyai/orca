// A terminal started through the Store alias: after its tab is closed, or its workspace sleeps, are the server in the distro and the Windows helpers gone, and does closing warn?
import * as q from './lib.mjs'
import { openIt } from './drafts.mjs'
import { terminal } from './bridge-drop.mjs'
import { verdict } from './mv.mjs'
const { log, js, sleep } = q, D = 'qarun', J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n)
const guest = (s) => q.wsl('-d', D, '-u', 'u', '-e', 'bash', '-c', `echo ${Buffer.from(s).toString('base64')}|base64 -d|bash`)
const on = (port) => guest(`for p in $(pgrep -f '^python3 -m http.server ${port}'); do echo $p $(sed 's/.*) //' /proc/$p/stat | cut -d' ' -f20); done 2>/dev/null; true`).trim()
const helpers = () => new Map(q.ps(`Get-CimInstance Win32_Process -Filter "name='wsl.exe' or name='wslhost.exe'" | %{ "$($_.ProcessId)@$($_.CreationDate.Ticks) $($_.Name) parent $($_.ParentProcessId) $(($_.CommandLine -split ' ')[0])" }`).split(/\r?\n/).filter(Boolean).map((l) => [l.split(' ')[0], l]))
const press = async (at, button = 'left') => { if (!Array.isArray(at)) return 'NOT FOUND ' + at; const k = await q.win(); await k.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] }); await sleep(300); for (const type of ['mousePressed', 'mouseReleased']) await k.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button, clickCount: 1 }); k.close(); await sleep(1500); return `${button} ${at.map(Math.round)}` }
const mid = (e) => js(`const e=${e};if(!e)return null;const r=e.getBoundingClientRect();return [r.x+Math.min(60,r.width/2),r.y+r.height/2]`)
const enter = async () => { const k = await q.win(); await k.press('Enter', 13); k.close() }
const dialogs = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,600))`)
async function start(port, name) {
  const before = helpers(); const t = await js(`const t=g().createTab(g().activeWorktreeId);const id=t?.id??t;g().setActiveTab?.(id);await zz(12000);return id`); await terminal(); await q.type(`python3 -m http.server ${port}`); await enter(); await sleep(8000)
  await sleep(4000); const mine = [...helpers()].filter(([k]) => !before.has(k)), pid = on(port); log(`${name}: tab ${t}, server ${pid}, new helpers ${J(mine.map(([, l]) => l))}`); await q.shot('alias-' + port); if (!pid) throw new Error(`SETUP: no server on ${port}`); return { t, mine, pid }
}
async function gone(name, port, { mine, pid }) {
  for (const s of [15, 60]) { await sleep(s === 15 ? 15000 : 45000); const h = helpers(), left = mine.filter(([k]) => h.has(k)).map(([, l]) => l), srv = on(port); log(`${name}, after ${s} s: server ${J(srv)}, helpers left ${J(left)}`); if (s === 60) { verdict(`${name}: the server in the distro is gone after 60 s`, srv !== pid, { before: pid, after: srv }); verdict(`${name}: its Windows helpers are gone after 60 s`, mine.length ? !left.length : null, left) } }
  if (on(port) === pid) log('the test ends the leftover server ' + guest(`p=${pid.split(' ')[0]}; [ "$(sed 's/.*) //' /proc/$p/stat | cut -d' ' -f20)" = ${pid.split(' ')[1]} ] && tr '\\0' ' ' < /proc/$p/cmdline | grep -q 'http.server ${port}' && kill $p; true`))
}
export async function aliasClose(U, w) {
  await openIt(U); await sleep(3000); const a = await start(8124, 'close')
  log('close button ' + await press(await js(`const u=(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).find(t=>t.entityId===A.t)?.id,b=[...document.querySelectorAll('[data-tab-id]')].find(e=>[A.t,u].includes(e.dataset.tabId)&&e.getClientRects().length)?.querySelector('[data-tab-close-button],button[aria-label^="Close"]');if(!b)return 'no button';const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`, { t: a.t })))
  const warned = await dialogs(); await q.shot('alias-close'); log(`REPORT closing the tab warned about the running program: ${warned.length ? 'yes ' + J(warned) : 'no'}`); if (warned.length) log('confirmed ' + await press(await mid(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>b.getClientRects().length&&/^(Close|Stop|End|Terminate)/.test(b.innerText.trim())&&!/Cancel/.test(b.innerText))`)))
  await sleep(2000); const open = await js(`return (g().tabsByWorktree[g().activeWorktreeId]||[]).some(t=>t.id===A.t)`, { t: a.t }); if (open) { verdict('close: the tab closes', false, await dialogs()); return } await gone('close', 8124, a)
  const S = U.replace(/cw$/, 'aside'); log('worktree ' + guest(`git -C ~/${w}/cw worktree add -q -b aside ~/${w}/aside; ls ~/${w}`)); await js(`const r=g().repos.find(r=>r.path===A.p);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'}).catch(()=>{});await g().fetchWorktrees(r.id);await zz(2000);return 1`, { p: U })
  const side = await openIt(S); if (!side?.id) throw new Error('SETUP: the second worktree is not listed'); await sleep(8000); const b = await start(8125, 'sleep'); await openIt(U); await sleep(3000)
  log('menu ' + await press(await mid(`[...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===${JSON.stringify(side.id)}&&!e.closest('[data-tab-group-body-id]')&&e.getClientRects().length)`), 'right')); log('Sleep ' + await press(await mid(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.getClientRects().length&&/^Sleep/.test(e.innerText.trim()))`))); await sleep(2000); const ask = await dialogs(); await q.shot('alias-sleep'); log(`REPORT Sleep warned about the running program: ${ask.length ? 'yes ' + J(ask) : 'no'}`); if (ask.length) log('confirmed ' + await press(await mid(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>b.getClientRects().length&&/Sleep/.test(b.innerText))`))); await gone('sleep', 8125, b); await openIt(U)
}
