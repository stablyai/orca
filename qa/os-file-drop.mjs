// #83808: files dropped from Windows onto the editor of a project on a WSL host. The drop goes in as a browser-level drag (CDP Input.dispatchDragEvent) with real paths, so Orca's own drop handling runs; only Explorer itself is not involved
import { mkdirSync, writeFileSync } from 'node:fs'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject } from './bridge-drop.mjs'
const { log, js, sleep, step } = q, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n), tag = 'osdrop'
const inside = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-c', c).trim()
export async function run() {
  app(); try {
    const w = `d${Date.now().toString(36).slice(-4)}`, CW = `/home/u/${w}/cw`, U = (p) => `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw\\${p}`, WIN = 'C:\\qadrop\\win.txt'; mkdirSync('C:\\qadrop', { recursive: true }); writeFileSync(WIN, 'from windows\n')
    await hostProject(tag, w); log('files ' + inside(`cd ${CW} && mkdir -p src/deep && echo real > src/app.txt && echo inner > src/deep/in.txt && echo second > src/b.txt && git add -A && git -c user.name=qa -c user.email=qa@example.invalid commit -qm files; git status --short; find . -type f -not -path './.git/*'`))
    const drops = () => inside(`cd ${CW}; find .orca -type f 2>/dev/null | while read f; do echo "$f=$(head -c 60 "$f")"; done; git status --short`).replaceAll('\n', ' ; ')
    const see = async (t) => { const s = await js(`return {files:(g().openFiles||[]).map(f=>[f.filePath,f.relativePath,f.isDirty??null]),strip:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().slice(0,50)),editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.slice(0,120)),messages:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,250))}`).catch(String); await q.shot(t.replace(/\W+/g, '-')); log(`RESULT ${t}: ${short(s)}; .orca and Git status "${drops()}"`); return s }
    const o = await openIt(CW); await js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(5000);return 1`, { id: o.id, f: `${CW}/a.txt` }); const front = (n) => q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&e.innerText.trim().startsWith(${JSON.stringify(n)}))`)); for (let i = 0; i < 5 && !(await js(`return [...document.querySelectorAll('.monaco-editor')].some(e=>e.offsetParent)`)); i++) { log('file tab ' + await front('a.txt')); await sleep(4000) } await see('before any drop')
    const drop = async (files) => {
      const at = await js(q.rect(`[...document.querySelectorAll('.monaco-editor')].find(e=>e.offsetParent)`)); if (!Array.isArray(at)) throw new Error('SETUP: no editor to drop on ' + at); const W = await q.win(), data = { items: [], files, dragOperationsMask: 1 }
      await js(`window.qaDrops=[];if(!window.qaDropSeen){window.qaDropSeen=1;window.addEventListener('drop',e=>window.qaDrops.push([e.isTrusted,[...e.dataTransfer.files].map(f=>f.name),e.target.className?.toString().slice(0,60)]),true)}return 1`)
      for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) { await W.send('Input.dispatchDragEvent', { type, x: at[0], y: at[1], data }); await sleep(250) } W.close(); await sleep(8000); log(`dropped ${short(files)} at ${short(at)}, the page saw ${short(await js(`return window.qaDrops`))}`)
    }
    const save = async (text) => { log('editor ' + await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`))); await sleep(500); await q.type(text); await q.ctrl('s', 83); await sleep(5000) }
    const step1 = async (n, file, word, path) => { await drop([path]); const s = await see(`${n}, dropped ${file}`); await save(word); const real = inside(`cat ${CW}/${file}`); await see(`${n}, typed and saved`); log(`RESULT ${n}: the real file ${real.includes(word) ? 'CHANGED' : 'DID NOT CHANGE'} (${short(real)}); opened in place ${s.files?.some?.((f) => f[0] === `${CW}/${file}`)}; copies in .orca/drops "${inside(`ls -A ${CW}/.orca/drops 2>/dev/null`).replaceAll('\n', ' ')}"`) }
    await step1('1', 'src/app.txt', 'TYPED1', U('src\\app.txt')); await step1('2, the same file again', 'src/app.txt', 'TYPED2', U('src\\app.txt')); await step1('3, the \\\\wsl$ spelling', 'src/b.txt', 'TYPED3', U('src\\b.txt').replace('wsl.localhost', 'wsl$'))
    await drop([WIN, U('src')]); await see('4, one drop with a file from C: and a folder of the project')
    await drop([WIN, U('src'), U('a.txt')]); await see('5, the same with a project file added')
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { await q.killApp().catch(() => ''); process.exit(0) }
}
