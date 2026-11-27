// Scratch rig: a TUI-agent-like terminal program. Redraws a status area ~20x/s, prints tool output in bursts,
// and times its own CPR (CSI 6 n) and DECRQM (CSI ? 2026 $ p) queries the way fish/TUIs do. Usage: node sim.mjs <log> <seconds>
import fs from 'node:fs'

const [logFile, secondsArg] = process.argv.slice(2)
const durationMs = Number(secondsArg ?? 180) * 1000
const TIMEOUT_MS = 5_000
const started = Date.now()
const pending = []
const results = []
let input = ''
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
}
process.stdin.setEncoding('latin1')
process.stdin.on('data', (chunk) => {
  input += chunk
  for (;;) {
    const cpr = /\x1b\[\??(\d+);(\d+)R/.exec(input)
    const rqm = /\x1b\[\?(\d+);(\d+)\$y/.exec(input)
    const hit = [cpr && { m: cpr, kind: 'cpr' }, rqm && { m: rqm, kind: 'decrqm' }]
      .filter(Boolean)
      .sort((a, b) => a.m.index - b.m.index)[0]
    if (!hit) {
      break
    }
    input = input.slice(hit.m.index + hit.m[0].length)
    const index = pending.findIndex((q) => q.kind === hit.kind)
    if (index !== -1) {
      const [q] = pending.splice(index, 1)
      results.push({ kind: q.kind, ms: Date.now() - q.at })
    }
  }
  if (input.length > 4096) {
    input = input.slice(-256)
  }
})

const write = (text) => process.stdout.write(text)
const line = (n) => `\x1b[38;5;${(n % 200) + 20}m${'▏tool output '.repeat(6)}${n}\x1b[0m\r\n`
let frame = 0
const redraw = setInterval(() => {
  frame += 1
  // Save cursor, paint a 3-line status block, restore: the shape of an agent spinner/footer redraw.
  write(
    `\x1b7\x1b[1;1H\x1b[2K\x1b[1;36m⠋ Working… ${frame}\x1b[0m\x1b[2;1H\x1b[2K${'─'.repeat(70)}\x1b[3;1H\x1b[2K> ${'x'.repeat(frame % 40)}\x1b8`
  )
  write(line(frame))
}, 50)
const burst = setInterval(() => {
  let text = ''
  for (let n = 0; n < 1500; n += 1) {
    text += line(n)
  }
  write(text)
}, 10_000)
const ask = (kind, seq) => {
  pending.push({ kind, at: Date.now() })
  write(seq)
}
let asked = 0
const queries = setInterval(() => {
  asked += 1
  ask('cpr', '\x1b[6n')
  if (asked % 2 === 0) {
    ask('decrqm', '\x1b[?2026$p')
  }
}, 1_000)
const expire = setInterval(() => {
  const now = Date.now()
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (now - pending[i].at > TIMEOUT_MS) {
      results.push({ kind: pending[i].kind, ms: null })
      pending.splice(i, 1)
    }
  }
}, 250)

setTimeout(() => {
  for (const t of [redraw, burst, queries, expire]) {
    clearInterval(t)
  }
  const summary = { pid: process.pid, ms: Date.now() - started, results, pendingAtEnd: pending.length }
  fs.writeFileSync(logFile, JSON.stringify(summary))
  write('\r\nfleet-gate agent sim done\r\n')
  process.exit(0)
}, durationMs)
