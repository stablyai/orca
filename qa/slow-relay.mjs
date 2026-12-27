// passes TLS bytes on to one address at a limited speed: slow-relay.mjs <address> <bytes per second> <log file>
import { appendFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
const [, , to, rate, file] = process.argv, per = Number(rate) / 10, say = (m) => appendFileSync(file, `${new Date().toISOString().slice(11, 23)} ${m}\n`); let n = 0
createServer((c) => { const id = ++n, s = connect(443, to); let left = [], sent = 0, over = false; say(`#${id} open`); c.pipe(s); s.on('data', (d) => { left.push(d); s.pause() }); s.on('end', () => { over = true })
  const iv = setInterval(() => { let room = per; while (room > 0 && left.length) { const d = left[0].subarray(0, room); if (d.length === left[0].length) left.shift(); else left[0] = left[0].subarray(d.length); c.write(d); room -= d.length; sent += d.length } if (left.length < 2) s.resume(); if (over && !left.length) { clearInterval(iv); c.end() } }, 100)
  const end = (w) => () => { clearInterval(iv); s.destroy(); c.destroy(); say(`#${id} ${w}, ${sent} bytes`) }; c.on('close', end('closed')); c.on('error', end('client error')); s.on('error', end('server error')) }).listen(443, '127.0.0.77', () => say('listening')).on('error', (e) => { say('ERROR ' + e.message); process.exit(1) })
