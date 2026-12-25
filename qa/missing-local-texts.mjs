// #82839: unsaved text of a local project's worktree that Git stops listing for a while. The worktree is on a letter made with subst: a stand-in for a drive that goes away. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { short, listed, cards, state, stored, edit, menu } from './missing-workspace-texts.mjs'
import { sessionRows } from './ssh-old-move.mjs'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, L = 'V:'
const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', '-C', cwd, ...a], { encoding: 'utf8', windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
const VIEW = `[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`
export async function run(...names) {
  app(); let i = 0
  for (const how of names) {
    const w = `n${++i}${Date.now().toString(36).slice(-4)}`, tag = 'ml' + w, T = join(q.tmp, w), CW = join(T, 'cw'), OTHER = join(T, 'other'), VOL = join(T, 'vol'), REC = join(T, 'record'), WT = `${L}\\${w}\\wt`, word = 'TEXT' + w; log(`##### ${how}`)
    const on = () => q.cmd(`subst ${L} "${VOL}"`), off = () => q.cmd(`subst ${L} /d`), refetch = () => js(`for(const r of g().repos)if(r.path.includes(A.w))await g().fetchWorktrees(r.id);return 1`, { w }).catch(String), here = async () => (await listed(w)).some((p) => p.replaceAll('/', '\\') === WT)
    const wait = async (want) => { const t = Date.now(); let asked = false; while (Date.now() - t < 120000) { if (await here() === want) return `${Date.now() - t} ms, ${asked ? 'asked by the script' : 'by Orca itself'}`; if (Date.now() - t > 45000) { asked = true; await refetch() } await sleep(1500) } return null }
    const look = async (t, term = word) => { let l; try { l = await q.eachWindow(`const has=v=>typeof v==='string'&&v.includes(${JSON.stringify(term)});return {texts:Object.entries(g().editorDrafts||{}).filter(([,v])=>has(v)).map(([k,v])=>{const f=(g().openFiles||[]).find(f=>f.id===k)||{};return [f.filePath||decodeURIComponent(k).slice(-60),(f.worktreeId||'').replace(/^.*?::/,''),f.isUntitled||false,v]}),waiting:Object.values(g().strandedEditorDrafts||{}).flat().filter(d=>has(d.dirtyDraftContent)).length,active:(g().activeWorktreeId||'').replace(/^.*?::/,''),tabs:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim().slice(0,40)),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,250))}`) } catch (e) { l = [['ERROR', { error: String(e) }]] } await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`); log(`RESULT ${how}, ${t}: ${l.reduce((n, x) => n + (x[1]?.texts?.length ?? 0), 0)} copies in ${l.length} windows, notices ${l.reduce((n, x) => n + (x[1]?.toasts?.length ?? 0), 0)}, on this computer's disk in ${short(stored(tag, term))} | ${short(l, 2500)}`); sessionRows(tag, `${how}, ${t}`, w); return l }
    const goAway = () => { cpSync(join(CW, '.git', 'worktrees', 'wt'), REC, { recursive: true, force: true }); return `subst off: ${off() || 'ok'}; still there ${existsSync(WT)}; ${git(CW, 'worktree', 'prune', '-v')}` }
    const comeBack = async () => { on(); let e = ''; for (let k = 0; k < 8 && existsSync(WT); k++) { try { rmSync(WT, { recursive: true, force: true }) } catch (x) { e = x.code } await sleep(1000) } if (!existsSync(WT)) return `leftover folder deleted, git worktree add: ${git(CW, 'worktree', 'add', WT, 'wt')}`; cpSync(REC, join(CW, '.git', 'worktrees', 'wt'), { recursive: true }); return `the leftover folder is in use (${e}), Git's record put back by hand` }
    const away = async () => { log('away: ' + goAway()); const t = await wait(false); log(`LEFT THE SIDEBAR ${t}; cards ${short(await cards())}`); await sleep(6000); return t !== null }
    const back = async () => { log('back: ' + await comeBack()); const t = await wait(true); log(`BACK IN THE SIDEBAR ${t}`); await sleep(8000); return t !== null }
    const restart = async (t, closed) => { await sleep(5000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(2000); if (closed) log('while closed: ' + await closed()); await step(`start, ${t}`, () => q.startApp(tag, OFF)); await sleep(20000); log('listed ' + short(await listed(w))) }
    const disk = () => { try { return JSON.stringify(readFileSync(join(WT, 'a.txt'), 'utf8')) } catch (e) { return e.code } }
    try {
      for (const p of [CW, OTHER]) { mkdirSync(p, { recursive: true }); git(p, 'init', '-q', '-b', 'main'); for (const f of ['a', 'b']) writeFileSync(join(p, f + '.txt'), `base ${f}\n`); git(p, 'add', '-A'); git(p, 'commit', '-qm', 'base') }
      mkdirSync(join(VOL, w), { recursive: true }); q.cmd(`subst ${L} /d`); log('letter ' + (on() || 'ok') + ' ' + git(CW, 'worktree', 'add', '-q', '-b', 'wt', WT) + ' ' + git(CW, 'worktree', 'list'))
      await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); for (const p of [CW, OTHER]) await step('project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1000);await g().fetchWorktrees(r.id);await zz(2000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p }))
      if (!await here()) throw new Error('SETUP: the worktree is not listed')
      const o = await step('open wt', () => openIt(WT)); if (!o?.id) throw new Error('SETUP: the worktree does not open'); const file = (f) => js(`await g().openFile({filePath:A.f,relativePath:A.n,worktreeId:A.id,language:'plaintext',mode:'edit'},{preview:false});await zz(3500);return 1`, { f: `${WT}\\${f}`, n: f, id: o.id })
      if (/^windows/.test(how)) {
        log('Open in New Window ' + short(await menu(o.id, '/^Open in New Window/'))); await sleep(9000); const W = await q.win('*'); if (!W) throw new Error('SETUP: no second window'); await W.ev(`g().setActiveWorktree(A.id);await zz(4000);await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(4000);return 1`, { id: o.id, f: `${WT}\\a.txt` }); const p = await W.ev(q.rect(VIEW)); if (Array.isArray(p)) { await W.clickAt(p); for (const c of word + ' ') await W.char(c) } await sleep(6000); W.close()
      } else { await file('b.txt'); await step('unsaved text', () => edit(`${WT}\\a.txt`, o.id, 'a.txt', word)); await sleep(5000) }
      const t0 = await look('typed'); if (!t0.some((x) => x[1]?.texts?.length)) throw new Error('SETUP: the text is not there'); if (/^windows/.test(how) && !t0.some((x) => x[0] !== 'main' && x[1]?.texts?.length)) throw new Error('SETUP: the text is not in the second window')
      if (how === 'fast') {
        await file('b.txt'); log('editor ' + await q.click(q.rect(VIEW))); await sleep(800); await q.type('NEWEST'); const a = Date.now(); const said = goAway(), b = Date.now(); await refetch(); const c = Date.now(); log(`RESULT fast: letter and record gone ${b - a} ms after the last key, the list asked for by the script answered ${c - a} ms after it; ${said}`)
        const t = await wait(false); await sleep(6000); await look('away, a.txt'); await look('away, b.txt', 'NEWEST'); if (t === null || !await back()) throw new Error('SETUP: the workspace did not leave or come back'); await look('back, a.txt'); await look('back, b.txt', 'NEWEST'); await restart('at the end'); await openIt(WT); await sleep(5000); await look('after a restart, a.txt'); await look('after a restart, b.txt', 'NEWEST')
      } else if (how === 'delete') {
        await openIt(CW); log('Delete ' + short(await menu(o.id, '/^(Delete|Remove)(?! with)/'), 2500)); await sleep(10000); log(`LEFT THE SIDEBAR ${!await here()}`); await look('deleted'); for (const t of ['first restart', 'second restart']) { await restart(t); await look('after the ' + t) }
      } else {
        if (how === 'project') { await openIt(OTHER); await sleep(3000) } if (!await away()) throw new Error('SETUP: the workspace never left the sidebar'); await look('away')
        if (how === 'reopen') { log('Reopen ' + await q.click(q.rect(`[...document.querySelectorAll('[data-sonner-toast] button')].find(b=>/^Reopen/.test(b.innerText.trim()))`))); await sleep(6000); await look('after Reopen') }
        if (how === 'dismiss') { log('notice dismissed ' + short(await js(`const b=[...document.querySelectorAll('[data-sonner-toast] [data-close-button]')];for(const x of b)x.click();await zz(1500);return b.length`))); await look('notice dismissed'); await restart('wt back', comeBack); await look('started, nothing opened'); await openIt(WT); await sleep(6000); await look('started, wt opened'); await restart('at the end'); await openIt(WT); await sleep(5000); await look('after a second restart') } else {
          if (/^(quit|project|windowsquit)$/.test(how)) { await restart('wt still away'); await look('started, wt away') }
          if (how === 'project') { const id = await js(`const r=g().repos.find(r=>r.path.includes(A.w)&&/cw$/.test(r.path));return g().worktreesByRepo[r.id][0]?.id`, { w }); log('Remove Project ' + short(await menu(id, '/^Remove Project/'), 2500)); await sleep(10000); log('listed ' + short(await listed(w))); await look('project removed'); log('back: ' + await comeBack()); log('added again ' + short(await js(`const r=await g().addRepoPath(A.p,'git');await zz(2500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1000);await g().fetchWorktrees(r.id);await zz(3000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: CW }))); await openIt(WT); await sleep(6000); await look('project added again'); for (const t of ['first restart', 'second restart']) { await restart(t); await openIt(WT); await sleep(5000); await look('after the ' + t) } } else {
            if (!await back()) throw new Error('SETUP: the workspace did not come back'); await look('back, nothing opened'); await openIt(WT); await sleep(5000); await look('back, wt opened'); log('a.txt on disk ' + disk()); await restart('at the end'); await openIt(WT); await sleep(5000); await look('after a restart')
          }
        }
      }
      log('a.txt on disk at the end ' + disk())
    } catch (e) { log(/SETUP/.test(e.message) ? `${e.message}, case not run` : `CASE ${how} THREW ${e.stack}`); await q.shot('threw-' + w).catch(() => '') } try { await q.killApp() } catch {} await sleep(2000); log('letter off ' + off())
  }
  process.exit(0)
}
