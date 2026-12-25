// #79566: kept chats of a moved project that really started, beside one that never started: close one of each, then Close Others. The agent is a stand-in
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n)
const tail = `const n=s=>String(s).slice(-6)`
const tabs = async (t, tag) => {
  const r = await q.eachWindow(`${tail};const s=g(),id=s.activeWorktreeId;return {on:id?.replace(/^.*?::/,''),bar:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim().slice(0,30)+' #'+n(e.getAttribute('data-tab-id'))),chatsAnywhere:Object.entries(s.unifiedTabsByWorktree).flatMap(([k,v])=>v.filter(t=>t.contentType==='agent-session').map(t=>[k.replace(/^.*?::/,'').slice(-24),t.label,n(t.id)])),kept:[...document.querySelectorAll('[data-testid=wsl-moved-chat]')].map(e=>e.innerText.replace(/\\n+/g,' '))}`)
  for (const [k, x] of r) log(`${t}: WINDOW ${String(k).slice(0, 8)} ${short(x)}`); await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`); return r.find(([k]) => k === 'main')?.[1]
}
const at = (id) => `const e=[...document.querySelectorAll('[data-tab-id]')].find(e=>e.offsetParent&&e.getAttribute('data-tab-id').endsWith(${JSON.stringify(id)}));if(!e)return null;e.scrollIntoView({inline:'nearest'});const r=e.getBoundingClientRect();return [r.x+Math.min(40,r.width/3),r.y+r.height/2]`
async function menu(id, item) {
  const W = await q.win(); try {
    const p = await W.ev(at(id)); if (!Array.isArray(p)) return `NO TAB #${id}`
    for (const type of ['mousePressed', 'mouseReleased']) await W.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'right', clickCount: 1 }); await q.sleep(1200)
    const m = await W.ev(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&${item}.test(e.innerText.trim()))`)); if (!Array.isArray(m)) return `NO ITEM ${item}`; await W.clickAt(m); await q.sleep(1500)
    const asks = await W.ev(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,250))`)
    const b = await W.ev(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^(Close tabs|Close|Close chat|Close anyway|Stop)$/.test(b.innerText.trim()))`)); if (Array.isArray(b)) await W.clickAt(b)
    return short(['clicked', asks, b && 'confirmed'])
  } finally { W.close() }
}
// the saved tab rows of our own test project, as text around every chat row
function savedTabs(tag, w) {
  const out = []; const add = (f, s) => { for (let i = s.indexOf('agent-session'), n = 0; i >= 0 && n < 12; i = s.indexOf('agent-session', i + 1), n++) out.push(`${f.split(/[\\/]/).pop()}: ${s.slice(Math.max(0, i - 200), i + 130).replace(/\s+/g, ' ')}`) }
  for (const f of q.stateFiles(tag)) try {
    if (/\.json$/.test(f)) { const s = readFileSync(f, 'utf8'); if (s.includes(w)) add(f, s) } else if (/\.(db|sqlite)$/.test(f)) { const db = new DatabaseSync(f, { readOnly: true }); for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) for (const r of db.prepare(`select * from "${name}"`).all()) for (const v of Object.values(r)) if (typeof v === 'string' && v.includes(w)) add(`${f}:${name}`, v); db.close() }
  } catch (e) { out.push(`${f.split(/[\\/]/).pop()} not read: ${e.message}`) }
  return out.join('\n') || 'no saved chat rows'
}
export const record = () => js(`if(!window.__con){window.__con=[];for(const k of ['log','info','warn','error']){const f=console[k];console[k]=(...a)=>{window.__con.push(new Date().toISOString().slice(11,23)+' '+k+' '+a.map(x=>typeof x==='string'?x:(x&&x.stack)||JSON.stringify(x)).join(' ').slice(0,400));f(...a)}}addEventListener('error',e=>window.__con.push('error '+e.message));addEventListener('unhandledrejection',e=>window.__con.push('rejection '+String(e.reason?.stack||e.reason).slice(0,400)))}return window.__con.splice(0)`)
export async function run() {
  app(); const id = Date.now().toString(36).slice(-4), w = 'k' + id, tag = 'kp' + id, U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`
  const pref = (p) => js(`await g().updateProject('repo:'+g().repos.find(r=>r.path===A.u).id,{localWindowsRuntimePreference:A.p});await zz(2000);return 1`, { u: U, p })
  const show = async () => { await openIt(`/home/u/${w}/cw`); await q.sleep(5000) }
  const again = async (t) => { await q.sleep(8000); await step('end by force', async () => (await q.killApp()).slice(0, 40)); q.hold('qarun'); await step('start again', () => q.startApp(tag, OFF)); await q.sleep(15000); await show(); return tabs(t, tag) }
  const ids = (r) => (r?.bar || []).map((x) => x.split('#').pop())
  try {
    q.hold('qarun'); log('stand-in agent ' + q.buildAgent()); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
    await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U })); await pref({ kind: 'windows-host' }); await step('open', () => openIt(U)); await q.sleep(4000)
    for (const n of [1, 2, 3, 4]) { for (let i = 0; i < 3; i++) { const r = await step(`new chat ${n}`, () => q.newChat(`turn-1 edit-${n}`), 200); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) break; await q.esc(); await q.sleep(4000) } log(`chat ${n} answers ` + short(await q.say(`turn-1 edit-${n}b`, 7000), 500)) }
    const started = await js(`return g().unifiedTabsByWorktree[g().activeWorktreeId].filter(t=>t.contentType==='agent-session').map(t=>t.id.slice(-6))`)
    await pref({ kind: 'wsl', distro: 'qarun' }); await step('a chat that never starts', () => q.newChat('turn-1 never'), 900); const all = await js(`return g().unifiedTabsByWorktree[g().activeWorktreeId].filter(t=>t.contentType==='agent-session').map(t=>t.id.slice(-6))`), never = all.find((x) => !started.includes(x)); log(`started ${started}, never started ${never}`); log('AGENT\n' + q.agentTail(12))
    await tabs('before the move', tag); await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 900); await q.leaveSettings(); await q.sleep(8000); await show(); let r = await tabs('after the move', tag)
    if (!ids(r).some((x) => all.includes(x))) { log('NOTE: the chats are not in the bar of the moved workspace; opened from "Moved to WSL hosts"'); for (let i = 0; i < 5; i++) { await step(`open kept chat ${i}`, () => q.openMoved('cw', i), 250) } r = await tabs('kept chats opened', tag) }
    const where = r.on, chats = ids(r).filter((x) => all.includes(x)), first = started.find((x) => chats.includes(x)); log(`the bar is of ${where}, its chats ${chats}`); if (chats.length < 3) { log('SETUP: fewer than three kept chats in one bar, case not run'); return }
    const again2 = where === `/home/u/${w}/cw` ? again : async (t) => { const x = await again(t); await step('open a kept chat', () => q.openMoved('cw', 0), 250); return (await tabs(t + ', a kept chat opened', tag)) || x }
    for (const [name, x] of [['a started chat', first], ['the chat that never started', never]]) {
      if (!chats.includes(x)) { log(`NOT RUN: ${name} is not in the bar`); continue }
      log(`close ${name} #${x}: ` + await menu(x, '/^Close(\\s|$)/')); await q.sleep(300); r = await tabs(`${name} closed`, tag); const now = !ids(r).includes(x); await q.sleep(3000); r = await tabs(`${name} closed, 3 s later`, tag); const later = !ids(r).includes(x); r = await again2(`restart after ${name} was closed`)
      log(`RESULT close ${name}: gone at once ${now}, after 3 s ${later}, after a restart ${!ids(r).includes(x) && !r.chatsAnywhere.some((c) => c[2] === x)}`)
    }
    const others = ids(r), keep = others.find((x) => !all.includes(x)) ?? others[0]; await record(); log(`Close Others on #${keep} of ${others}: ` + await menu(keep, '/^Close Others/')); r = await tabs('others closed', tag); const a = ids(r); await q.sleep(3000); r = await tabs('others closed, 3 s later', tag); const b = ids(r)
    log('CONSOLE from the click on\n' + (await record()).join('\n')); await q.sleep(5000); log('SAVED TABS before the restart\n' + savedTabs(tag, w)); r = await again2('restart after Close Others')
    const left = (l) => l.filter((x) => all.includes(x) && x !== keep); log(`RESULT Close Others: chats left at once ${left(a).length}, after 3 s ${left(b).length}, after a restart ${left(ids(r)).length} in the bar and ${r.chatsAnywhere.filter((c) => all.includes(c[2]) && c[2] !== keep).length} anywhere`)
  } catch (e) { log('CASE THREW ' + e.stack) } finally { try { await q.killApp() } catch {} process.exit(0) }
}
