// LAB ONLY: the real prompt-keyword check, before and after
import { readFileSync } from 'node:fs'
import * as before from '../../src/main/runtime/terminal/wait/lab-old-check-state'
import * as after from '../../src/main/runtime/terminal/wait/wait-blocked-check-state'

const digits = Array.from({ length: 30000 }, (_, i) => `${100000 + i}\r\n`).join('')
const code = Array.from(
  { length: 1500 },
  (_, i) => `\x1b[32m  const value${i} = await readThePermissionRecord(path, options)\x1b[0m\r\n`
).join('')
const runtime = 'bun' in process.versions ? 'bun' : 'node'
for (const [name, text] of [
  ['digits', digits],
  ['code', code],
  ['agent', readFileSync(process.argv.at(-1)!, 'utf8')]
]) {
  for (const size of [24, 256, 4096, 65536]) {
    const chunks = Array.from({ length: 16 }, (_, i) =>
      Buffer.from(text.slice(i * 7, i * 7 + size)).toString()
    )
    const loops = Math.ceil(4_000_000 / size)
    const time = (m: typeof before): number => {
      let best = Infinity
      for (let round = 0; round < 7; round++) {
        const state = m.createWaitBlockedCheckState()
        const start = performance.now()
        for (let i = 0; i < loops; i++) {
          m.matchWaitBlockedKeyword(state, chunks[i % 16])
        }
        best = Math.min(best, ((performance.now() - start) * 1000) / loops)
      }
      return best
    }
    console.log(
      `${runtime} ${name} ${size} before ${time(before).toFixed(2)} after ${time(after).toFixed(2)} us per chunk`
    )
  }
}
const words =
  'press enter|press t to trust|do you trust|trust this|trusted workspace|permission required|requires permission|allow once|allow always|update available|choose working directory|codex just got an upgrade|hooks need review'.split(
    '|'
  )
const parts = [
  ...words,
  ...words.flatMap((word) => word.split(' ')),
  'x',
  '\n',
  'é',
  'İ',
  '日',
  '1'
]
let seed = 7
const random = (n: number): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return (seed >> 8) % n
}
let differences = 0
let hits = 0
let a = before.createWaitBlockedCheckState()
let b = after.createWaitBlockedCheckState()
for (let i = 0; i < 300000; i++) {
  if (random(20) === 0) {
    a = before.createWaitBlockedCheckState()
    b = after.createWaitBlockedCheckState()
  }
  let chunk = ''
  for (let j = random(5); j >= 0; j--) {
    const part = parts[random(parts.length)]
    const cut = random(3) === 0 ? part.slice(random(part.length)) : part
    chunk += `${random(3) === 0 ? cut.toUpperCase() : cut}${random(2) === 0 ? ' ' : ''}`
  }
  const expected = before.matchWaitBlockedKeyword(a, chunk)
  hits += Number(expected)
  differences += Number(expected !== after.matchWaitBlockedKeyword(b, chunk))
}
console.log(`${runtime} same answers: ${differences} differences in 300000 chunks, ${hits} hits`)
