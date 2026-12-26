// marker-watch.mjs <folder> <name> <log> [<cli index.js>]: notes to the millisecond when a file appears, changes or goes; a process of its own, since the test script blocks on its own calls
// with <cli>: as soon as the file is there, runs `orca` commands and notes when they answer
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const [, , folder, name, log, cli] = process.argv; let last = null, asked = false
const put = (x) => appendFileSync(log, `${new Date().toISOString().slice(11, 23)} ${x}\n`)
function ask(...args) {
  const from = Date.now(), env = { ...process.env, ORCA_USER_DATA_PATH: folder }; delete env.NODE_OPTIONS; let out = ''
  const child = spawn(process.execPath, [cli, ...args], { env, windowsHide: true }); put(`CLI start: orca ${args.join(' ')}`)
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d })
  child.on('close', (code) => put(`CLI end: orca ${args.join(' ')} -> exit ${code} after ${Date.now() - from} ms, answered: ${out.replace(/\s+/g, ' ').slice(0, 500)}`))
}
put('watching ' + join(folder, name))
setInterval(() => {
  let now = null; try { now = readFileSync(join(folder, name), 'utf8') } catch (e) { if (e.code !== 'ENOENT') now = 'cannot read ' + e.code }
  if (now === last) return
  put(now === null ? 'GONE' : 'THERE ' + now.slice(0, 400)); last = now
  if (now && cli && !asked) { asked = true; setTimeout(() => ask('repo', 'list', '--json'), 300); setTimeout(() => ask('repo', 'list', '--json'), 2500); setTimeout(() => ask('status', '--json'), 2500) }
}, 15)
setTimeout(() => process.exit(0), 240000)
