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
const FULL = !process.env.SEED
for (const [name, text] of FULL
  ? [
      ['digits', digits],
      ['code', code],
      ['agent', readFileSync(process.argv.at(-1)!, 'utf8')]
    ]
  : []) {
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
// The phrases come from main's own file, not from a copy here.
const file = readFileSync(process.argv.at(-2)!, 'utf8')
const literal = /KEYWORD_PATTERN =\s*\/(.*)\/(\w*)\n/.exec(file)!
const words = literal[1].split('|')
const special = words.filter((word) => !/^[a-z ]+$/.test(word))
console.log(
  `${runtime} ${words.length} phrases, flags ${literal[2]}, longest ${Math.max(...words.map((w) => w.length))}; not plain a-z and space: ${JSON.stringify(special)}`
)
if (special.length > 0 || literal[2] !== 'i' || words.length < 13) {
  throw new Error('the split is not safe')
}
const answer = (m: typeof before, ...chunks: string[]): boolean => {
  const state = m.createWaitBlockedCheckState()
  return chunks.map((chunk) => m.matchWaitBlockedKeyword(state, chunk)).some(Boolean)
}
// Every phrase in every split over two chunks, in three cases, alone and inside a long line.
let splits = 0
for (const word of words) {
  for (const text of [word, word.toUpperCase(), word.replace(/\b./g, (c) => c.toUpperCase())]) {
    for (const pad of ['', 'x'.repeat(100)]) {
      for (let at = 0; at <= text.length; at++) {
        for (const m of [before, after]) {
          if (!answer(m, pad + text.slice(0, at), text.slice(at) + pad)) {
            throw new Error(`${runtime} missed ${word} split at ${at}`)
          }
        }
        splits++
      }
    }
  }
}
console.log(`${runtime} found in all ${splits} splits`)
// Every UTF-16 code unit in every place of every phrase.
const odd = new Set<string>()
let swaps = 0
for (const word of FULL ? words : []) {
  for (let at = 0; at < word.length; at++) {
    for (let code = 0; code < 65536; code++) {
      const text = word.slice(0, at) + String.fromCharCode(code) + word.slice(at + 1)
      swaps++
      if (answer(before, text) !== answer(after, text)) {
        odd.add(`U+${code.toString(16).toUpperCase().padStart(4, '0')} for ${word[at]}`)
      }
    }
  }
}
console.log(
  `${runtime} ${swaps} single-character swaps, different answers: ${[...odd].join(', ') || 'none'}`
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
let seed = +(process.env.SEED ?? 7)
const random = (n: number): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return (seed >> 8) % n
}
let differences = 0
let hits = 0
let a = before.createWaitBlockedCheckState()
let b = after.createWaitBlockedCheckState()
for (let i = 0; i < 1000000; i++) {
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
console.log(
  `${runtime} seed ${process.env.SEED ?? 7}: ${differences} differences in 1000000 chunks, ${hits} hits`
)
