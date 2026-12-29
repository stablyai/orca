// #92290: the log line of each terminal check appears, and names no folder. Reads Orca's own log files when the script ends.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { verdict } from './mv.mjs'
process.on('exit', () => {
  try {
    const lines = readdirSync(q.out).filter((x) => /^app-.*\.log$/.test(x)).flatMap((x) => readFileSync(join(q.out, x), 'utf8').split(/\r?\n/)).filter((l) => l.includes('Terminal check:'))
    const count = new Map(); for (const l of lines) count.set(l, (count.get(l) ?? 0) + 1); for (const [l, n] of [...count].slice(0, 40)) q.log(`CHECK LINE x${n} ${l.slice(0, 1200)}`)
    verdict('the log has the line "[wsl-move] Terminal check: N listed, M live"', lines.some((l) => /\[wsl-move\] Terminal check: \d+ listed, \d+ live/.test(l)), { lines: lines.length })
    const bad = lines.filter((l) => /[\\/]home[\\/]|wsl\.localhost|wsl\$|[A-Za-z]:[\\/]|::|\bcw\b|\bside\b/i.test(l)); verdict('no terminal check line names a folder', lines.length ? !bad.length : null, bad.slice(0, 3))
  } catch (e) { q.log('CHECK LINE failed ' + e) }
})
