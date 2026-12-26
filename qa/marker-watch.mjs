// marker-watch.mjs <folder> <name> <log>: notes to the millisecond when a file appears, changes or goes; a process of its own, since the test script blocks on its own calls
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const [, , folder, name, log] = process.argv; let last = null
const put = (x) => appendFileSync(log, `${new Date().toISOString().slice(11, 23)} ${x}\n`)
put('watching ' + join(folder, name))
setInterval(() => { let now = null; try { now = readFileSync(join(folder, name), 'utf8') } catch (e) { if (e.code !== 'ENOENT') now = 'cannot read ' + e.code } if (now !== last) { put(now === null ? 'GONE' : 'THERE ' + now.slice(0, 400)); last = now } }, 15)
setTimeout(() => process.exit(0), 240000)
