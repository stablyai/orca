// moves where some projects stay behind (#79629, #79757, #79775): set-up, the dialog read and pressed like a user, and what is where afterwards
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt, text as shown } from './drafts.mjs'
import { editSession } from './session-edit.mjs'
import { readFileSync } from 'node:fs'
const text = async () => { const t = await shown(); return Array.isArray(t) ? t.map((x) => x.replaceAll('\u00a0', ' ')) : t }
export { q, app, openIt, text, editSession }
export const { step, log, js, guest } = q
export const off = { ORCA_WSL_MOVE_AUTO: '0' }
export const U = (w, n) => `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\${n}`, L = (w, n) => `/home/u/${w}/${n}`
export const kill = () => step('kill', async () => { await q.sleep(6000); return (await q.killApp()).slice(0, 60) })
const verdicts = []
export const verdict = (name, ok, why = '') => { const v = `VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${name}${why ? ' | ' + (typeof why === 'string' ? why : JSON.stringify(why)).slice(0, 700) : ''}`; verdicts.push(v); log(v) }
/** each case on its own: a throw is no result, not a pass */
export async function cases(...list) { for (const [n, f] of list) { log(`\n===== ${n}`); try { await f() } catch (e) { verdict(n, null, 'THREW ' + (e.stack || e)); await q.shot('threw-' + n.replace(/\W+/g, '-')).catch(() => {}) } await kill().catch(() => {}) } log('\n' + verdicts.join('\n')); process.exit(0) }
export const state = () => js(`const s=g(),T=o=>Object.entries(o||{}).filter(([k,v])=>v?.length);return {hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state),repos:s.repos.map(r=>[r.path,r.executionHostId||'local',r.displayName]),folders:(s.folderWorkspaces||[]).map(f=>[f.name,f.folderPath,f.executionHostId||'local']),workspaces:Object.values(s.worktreesByRepo).flat().map(w=>w.path),tabs:T(s.unifiedTabsByWorktree).map(([k,v])=>[k.replace(/^[0-9a-f-]{36}::/,''),v.map(t=>t.contentType+':'+String(t.label).slice(0,30)+(t.executionHostId?'@'+t.executionHostId:''))])}`)
export const show = (t) => step(t, async () => { const a = await state(); if (typeof a === 'string') return a; log(t + '\n' + Object.entries(a).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`).join('\n')); return a }, 10)
/** adds a project, opens it and its a.txt, so it has a terminal and a file tab */
export async function add(p, { kind = 'git', open = true } = {}) {
  const r = await step('add ' + p, () => js(`const r=await g().addRepoPath(A.p,A.k);if(!r)return 'NO REPO '+document.body.innerText.slice(-300);await zz(1500);if(A.k==='git')await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().fetchWorktrees(r.id).catch(()=>{});await zz(2000);return {id:r.id,wt:(g().worktreesByRepo[r.id]||[]).map(w=>[w.id,w.path])}`, { p, k: kind }))
  if (open) for (const [, path] of r.wt ?? []) await file(path)
  return r
}
export async function file(path) { const a = await step('open ' + path, () => openIt(path)); await step('file tab', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return 1`, { f: path + (path[0] === '/' ? '/' : '\\') + 'a.txt', id: a.id })); return a }
/** what the workspace shows now: the text of a.txt and the terminal's screen */
export async function look(path) {
  const a = await step('open ' + path, () => openIt(path)); if (typeof a === 'string') return { path, found: false, a }
  const c = await q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); await q.sleep(4000); const t = await text()
  const term = await js(`const id=g().activeWorktreeId,t=(g().tabsByWorktree[id]||[])[0];if(!t)return 'no terminal tab';const u=(g().unifiedTabsByWorktree[id]||[]).find(x=>x.entityId===t.id||x.id===t.id);g().setActiveTab?.(t.id);await zz(5000);return {tab:t.title,ptys:(g().ptyIdsByTabId[t.id]||[]).length,screen:[...document.querySelectorAll('.xterm-rows,.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText.trim().slice(-200)),notice:(document.body.innerText.match(/[^\\n]*(stopped|not running|offline|no longer opens)[^\\n]*/gi)||[]).slice(0,4)}`)
  const r = { path, found: true, click: c, text: t, term }; log('LOOK ' + JSON.stringify(r)); await q.shot('look-' + path.replace(/\W+/g, '-').slice(-40)); return r
}
/** gives a project a saved tab of another machine, which no move can take */
export function block(tag, ids) {
  return editSession(tag, (v) => { const o = []; for (const id of ids) { const k = Object.keys(v.unifiedTabs ?? {}).find((k) => k.startsWith(id)), t = k && v.unifiedTabs[k]?.find((t) => t.contentType === 'editor'); if (t) { t.executionHostId = 'ssh:qa-gone'; o.push([k.replace(/^[0-9a-f-]{36}/, ''), t.label, t.executionHostId]) } else o.push([id, 'NO TAB', Object.keys(v.unifiedTabs ?? {}).length]) } return o })
}
export const DLG = `document.querySelector('[data-testid=wsl-move-dialog]')||[...document.querySelectorAll('[role=dialog]')].find(x=>/Move project|Move .* to the/.test(x.innerText))`
export const dlg = () => js(`const d=${DLG};if(!d)return null;return {text:d.innerText.replace(/\\n+/g,' | '),rows:[...d.querySelectorAll('[role=checkbox]')].map(c=>[c.closest('li')?.innerText.trim(),c.getAttribute('aria-checked'),c.disabled]),notMoving:[...d.querySelectorAll('[data-testid=wsl-move-not-moving]>ul>li')].map(l=>({text:l.innerText.replace(/\\n+/g,' | '),buttons:[...l.querySelectorAll('button')].map(b=>b.innerText+(b.disabled?' [disabled]':''))})),buttons:[...d.querySelectorAll('button')].filter(b=>b.innerText.trim()).map(b=>b.innerText+(b.disabled?' [disabled]':''))}`)
export async function settled(ms = 90000) { let d; for (const t = Date.now(); Date.now() - t < ms; await q.sleep(700)) { d = await dlg(); if (d && !/Checking/.test(d.text)) { await q.sleep(1500); const e = await dlg(); if (e && !/Checking/.test(e.text)) return e } } return d }
/** Settings > WSL hosts > More actions > Move projects, as a user opens it */
export async function openDialog(distro = 'qarun') {
  const r = await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(2500);const b0=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for '+A.distro));if(!b0)return 'NO MENU BUTTON '+document.querySelector('[data-settings-section="wsl-hosts"]')?.innerText;b0.dispatchEvent(new PointerEvent('pointerdown',e0));b0.dispatchEvent(new PointerEvent('pointerup',e0));if(!document.querySelector('[role=menu]'))b0.click();await zz(900);const m0=[...document.querySelectorAll('[role=menuitem]')].find(x=>/^Move projects/.test(x.innerText));if(!m0)return 'NO ITEM '+pop();m0.dispatchEvent(new PointerEvent('pointerdown',e0));m0.dispatchEvent(new PointerEvent('pointerup',e0));if(document.querySelector('[role=menu]'))m0.click();await zz(3000);return 'opened'`, { distro })
  if (r !== 'opened') { log(r); return null }
  const d = await settled(); log('DIALOG ' + JSON.stringify(d, null, 1)); return d
}
/** presses a button of the dialog, or of one "Not moving" row */
export const press = (re, row, last = false) => q.click(q.rect(`[...(${row ? `[...(${DLG}).querySelectorAll('[data-testid=wsl-move-not-moving]>ul>li')].find(l=>l.innerText.startsWith(${JSON.stringify(row)}))` : DLG})?.querySelectorAll('button')||[]].filter(b=>new RegExp(${JSON.stringify(re)}).test(b.innerText.trim())&&!b.disabled)${last ? '.at(-1)' : '[0]'}`))
export async function start() {
  const born = await js('return performance.timeOrigin'); log('Move: ' + await press('^Move')); let last = '', res = null
  for (const t = Date.now(); Date.now() - t < 240000; await q.sleep(500)) {
    const r = await Promise.race([js(`const d=${DLG}||document.querySelector('[role=dialog]');return [performance.timeOrigin,d?.innerText.replace(/\\n+/g,' | ')||'(closed)',!!document.querySelector('[data-testid=wsl-move-result]')]`).catch(() => null), q.sleep(4000)]); if (!r) continue
    if (r[1] !== last) { last = r[1]; log(`  ${Date.now() - t} ms ${last.slice(0, 500)}`) } if (r[0] !== born || r[2]) { res = r; break }
  }
  await q.sleep(8000); const d = await js(`return [...document.querySelectorAll('[role=dialog],[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`); log('RESULT ' + JSON.stringify(d)); return { done: !!res, shown: d }
}
export async function begin(tag, w, names, extra) {
  app(); q.hold('qarun'); log(guest('qarun', 'guest-mv.sh', w, ...names)); if (extra) await extra()
  await step('start app', () => q.startApp(tag, off)); await step('settings', q.basics); await step('external worktrees shown', () => js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'}});return 1`))
}
export const sums = (w) => guest('qarun', 'guest-sum.sh', w)
export const hostOf = (s, p) => s?.repos?.filter(([x]) => x === p).map(([, h]) => h).join() || 'none'
export const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`)
