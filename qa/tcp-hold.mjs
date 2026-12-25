// node tcp-hold.mjs <listen port> <target port> <file>: passes connections on; while <file> exists nothing goes through, open and new connections wait
import { createServer, connect } from 'node:net'
import { existsSync } from 'node:fs'
const [from, to, file] = process.argv.slice(2), S = new Set()
let held = existsSync(file)
createServer((a) => { const b = connect(Number(to), '127.0.0.1'); for (const s of [a, b]) { S.add(s); if (held) s.pause(); s.on('error', () => {}); s.on('close', () => { S.delete(s); a.destroy(); b.destroy() }) } a.on('data', (d) => b.write(d)); b.on('data', (d) => a.write(d)); if (held) for (const s of [a, b]) s.pause() }).listen(Number(from), '127.0.0.1')
setInterval(() => { const h = existsSync(file); if (h === held) return; held = h; for (const s of S) h ? s.pause() : s.resume() }, 25)
