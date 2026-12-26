// Orca restarts itself with an unsaved file open (#83364, #84070): does the old process go, does one new Orca come up and stay, is anything asked.
// A dev build ends when its parent ends; without a parent pid that watch is off, so the restarted Orca can live.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log, js, sleep } = q, J = (value, n = 1500) => JSON.stringify(value)?.slice(0, n)
export function noParent() {
  const file = join(q.tmp, 'no-parent.cjs').replace(/\\/g, '/')
  writeFileSync(file, `if (process.versions.electron && !process.argv.some((a) => a.startsWith('--type='))) Object.defineProperty(process, 'ppid', { get: () => 0 })\n`)
  // a process left over from the old Orca can hold its debug port, so the restarted Orca gets the port two further on
  const main = join(q.root, 'out/main/index.js'), text = readFileSync(main, 'utf8'), strict = /^['"]use strict['"];?/.exec(text)?.[0] ?? ''
  if (!text.includes('qa-second-port')) writeFileSync(main, `${strict}/*qa-second-port*/;(()=>{try{const f=require('fs');if(f.existsSync(${JSON.stringify(SECOND)}))require('electron').app.commandLine.appendSwitch('remote-debugging-port',f.readFileSync(${JSON.stringify(SECOND)},'utf8'))}catch(e){console.log('qa-second-port '+e)}})();` + text.slice(strict.length))
  return { NODE_OPTIONS: `--require=${file}` }
}
const SECOND = join(q.tmp, 'second-port')
/** who holds the debug ports, and what the new windows say when the main process asks them, without any debug port */
async function ports(first) {
  log('debug ports: ' + q.ps(`Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ? { $_.LocalPort -in ${first},${first + 1},${first + 2} } | % { $p=Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; "$($_.LocalPort) held by $($_.OwningProcess) $($p.Name) from $($p.CreationDate)" }`))
  log('processes older than the restart: ' + q.ps(`Get-CimInstance Win32_Process | ? { $_.Name -match '^(wsl|wslhost|wslrelay|electron|node|bun|conhost|OpenConsole)' } | % { $l="$($_.CommandLine)"; "$($_.ProcessId) <- $($_.ParentProcessId) $($_.CreationDate.ToString('HH:mm:ss')) " + $l.Substring(0,[Math]::Min(170,$l.Length)) }`))
  log('windows asked by the main process: ' + J(await within(q.mainJs(`return Promise.all(require('electron').BrowserWindow.getAllWindows().map(w=>Promise.race([w.webContents.executeJavaScript("[document.title,document.readyState,document.body.innerText.slice(0,200),!!window.__store]"),new Promise(r=>setTimeout(()=>r('no answer in 6 s'),6000))])))`), 9000)))
}
const within = (work, ms) => Promise.race([work.catch(() => null), sleep(ms).then(() => null)])
const owner = () => within(q.mainJs(`return [process.pid,process.ppid,Math.round(process.uptime()),require('electron').BrowserWindow.getAllWindows().length]`), 4000)
const lives = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
export const drafts = () => q.eachWindow(`return (g().openFiles||[]).filter(f=>f.isDirty).map(f=>[f.filePath,g().editorDrafts?.[f.id]??null])`).catch(String)
/** the new Orca doesn't answer: is it still there, does it use the processor, what runs below it, and where its main process is */
async function lookInside(pid) {
  const port = Number(readFileSync(join(q.tmp, 'app.port'), 'utf8')) + 1
  for (let i = 0; i < 6; i++) {
    log(`inside ${i}: ` + q.ps(`$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){"pid ${pid} there, CPU $($p.CPU) s, threads $($p.Threads.Count), responding $($p.Responding)"}else{"pid ${pid} is gone"}; $all=Get-CimInstance Win32_Process; $want=@(${pid}); for($k=0;$k -lt 4;$k++){ $kids=$all | ? { $want -contains $_.ParentProcessId -and $want -notcontains $_.ProcessId }; foreach($c in $kids){ $l="$($c.CommandLine)"; "  $($c.ProcessId) <- $($c.ParentProcessId) $($c.CreationDate.ToString('HH:mm:ss')) " + $l.Substring(0,[Math]::Min(260,$l.Length)); $want+=$c.ProcessId } }`))
    const stack = await new Promise((done) => {
      const stop = setTimeout(() => done('no stack in 10 s, the main process does not reach JavaScript'), 10000), end = (x) => { clearTimeout(stop); done(x) }
      fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json()).then(([t]) => {
        const ws = new WebSocket(t.webSocketDebuggerUrl); ws.onerror = () => end('inspector refused')
        ws.onopen = () => { ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' })); ws.send(JSON.stringify({ id: 2, method: 'Debugger.pause' })); ws.send(JSON.stringify({ id: 3, method: 'Runtime.evaluate', params: { expression: '1' } })) }
        ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method !== 'Debugger.paused') return; const frames = d.params.callFrames.map((f) => `${f.functionName || '?'} ${f.url.split(/[\\/]/).pop()}:${f.location.lineNumber + 1}:${f.location.columnNumber}`); ws.send(JSON.stringify({ id: 4, method: 'Debugger.resume' })); setTimeout(() => ws.close(), 300); end(frames.slice(0, 14)) }
      }).catch((e) => end('inspector: ' + e + ' ' + (e.cause?.code ?? '')))
    })
    log(`inside ${i}: main process stack ${J(stack, 3000)}`); const page = await fetch(`http://127.0.0.1:${port - 1}/json/list`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json()).then((l) => l.map((x) => [x.type, x.url.slice(-60)]), (e) => String(e) + ' ' + (e.cause?.code ?? '')); log(`inside ${i}: page list ${J(page)}`)
    if (await within(q.mainJs('return 1'), 4000) === 1 && Array.isArray(page)) { log(`inside ${i}: it answers again`); return }
    await sleep(15000)
  }
}
/** moves the a.txt tab in front into a window of its own */
export async function toSecondWindow() {
  const at = await js(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText))`)); if (!Array.isArray(at)) throw new Error('SETUP: no a.txt tab')
  const window = await q.win(); for (const type of ['mousePressed', 'mouseReleased']) await window.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'right', clickCount: 1 }); window.close(); await sleep(1500)
  log('Move to New Window ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/^Move to New Window/.test(e.innerText.trim()))`))); await sleep(15000)
  const now = await drafts(); log('unsaved texts by window ' + J(now)); if (!Array.isArray(now) || !now.some(([key, list]) => key !== 'main' && list?.length) || now.some(([key, list]) => key === 'main' && list?.length)) throw new Error('SETUP: the unsaved file is not only in the second window')
}
/** ask() starts the restart and returns its answer; phase() is the journal's phase, `mark` the one it has before the restart works on it */
export async function watchRestart({ title, ask, phase, mark, done }) {
  const was = Number(readFileSync(join(q.tmp, 'app.pid'), 'utf8')), first = await owner(); log(`old Orca ${was}, its main process says [pid, ppid, uptime, windows] ${J(first)}`)
  if (first?.[0] !== was || first[1] !== 0) throw new Error('SETUP: the parent pid is not hidden')
  const first1 = q.CDP; writeFileSync(SECOND, String(first1 + 2))
  const answer = await ask(), t = Date.now(), at = {}, seen = [], asked = new Set(); let fresh = null, shown = false
  const note = (key) => { at[key] ??= Date.now() - t }
  while (Date.now() - t < 150000) {
    const now = phase(), old = lives(was); if (now && now !== 'unreadable' && now !== seen.at(-1)?.[1]) seen.push([Date.now() - t, now, old ? 'old Orca alive' : 'old Orca gone'])
    if (!old) note('gone'); if (now && now !== 'unreadable' && now !== mark) { if (!at.left) at.aliveThen = old; note('left') } if (now === done) note('done')
    if (old) {
      const said = await within(q.eachWindow(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`), 3000)
      for (const [key, list] of Array.isArray(said) ? said : []) for (const text of Array.isArray(list) ? list : []) asked.add(`${key}: ${text}`)
      if (Date.now() - t > 10000 && !shown) { shown = true; await q.openAfterQuit(10) }
      if (asked.size && Date.now() - t > 40000) break
    } else if (!fresh) { q.dropFocus(); const who = await owner(); if (who && who[0] !== was && who[3]) { fresh = who; note('up'); q.usePort(first1 + 2); rmSync(SECOND, { force: true }) } } else if (at.done !== undefined) break
    await sleep(250)
  }
  let stays = null; if (fresh) { for (let i = 0; i < 8; i++) { await sleep(3000); const w = await owner(); log(`new Orca, ${Date.now() - t} ms: ${J(w)}`); if (!w) { await lookInside(fresh[0]); break } } await ports(first1); const again = await owner(); stays = again?.[0] === fresh[0] && Array.isArray(await within(js('return [document.title]'), 8000)) }
  const said = [...asked].filter((text) => /save|unsaved/i.test(text)); await q.shot(`${title}-end`.replace(/\W+/g, '-')).catch(() => '')
  log(`${title}: answer ${J(answer)}; ms after it ${J(at)}; journal ${J(seen)}; new Orca ${J(fresh)}; dialogs ${J([...asked], 3000)}`)
  return { answer, fresh, said, checks: { 'no question about unsaved files': !said.length, 'the old Orca ends': at.gone !== undefined, 'the old Orca is gone before the journal goes on': at.left !== undefined && at.aliveThen === false, 'a new Orca comes up by itself': !!fresh, 'it stays and its page answers': stays === true, 'the journal is finished without help': at.done !== undefined } }
}
