// LAB ONLY. node agent-text.mjs <dir>   about 5 MB shaped like a coding agent's screen: coloured diffs, tool
// headers, spinner repaints, box drawing, and words close to the prompt phrases without being one.
import { writeFileSync } from 'node:fs'
let seed = 11
const n = (k) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % k
const W =
  'permission requires update available press allow trust workspace directory config session const await return import path options result error value function render state queue token index buffer stream config'.split(
    ' '
  )
const words = (k) =>
  Array.from({ length: k }, () => W[n(W.length)])
    .join(' ')
    .replaceAll('update available', 'update')
    .replaceAll('requires permission', 'requires')
const E = '\x1b['
const parts = [
  () =>
    `${E}38;5;231m⏺${E}39m ${E}1mBash${E}22m(rg -n "${words(2)}" src/${words(1)}.ts)\r\n  ⎿  ${E}2m${words(8)}${E}22m\r\n`,
  () =>
    Array.from(
      { length: 6 },
      () =>
        `${E}48;2;4;47;46m${E}38;2;80;200;80m ${100 + n(900)} +  const ${W[n(26)]} = await ${W[n(26)]}(${words(2).replace(' ', ', ')})${E}0m\r\n`
    ).join(''),
  () =>
    `${Array.from({ length: 5 }, (_, i) => `\r${E}2K${E}38;5;174m${'·✢✳✶✻'[i]} Working… ${E}2m(${n(90)}s · ↓ ${n(9000)} tokens · esc to interrupt)${E}0m`).join('')}\r${E}2K`,
  () =>
    `╭${'─'.repeat(78)}╮\r\n│ ${E}1m>${E}0m ${words(6).slice(0, 72).padEnd(74)}│\r\n╰${'─'.repeat(78)}╯\r\n`,
  () => `${words(14)}.\r\n\r\n`,
  () => `${E}3A${E}0J${E}38;5;246m  ${words(9)}${E}39m\r\n${E}2B`
]
let out = ''
while (out.length < 4_600_000) {
  out += parts[n(parts.length)]()
}
const PHRASES =
  /press enter|press t to trust|do you trust|trust this|trusted workspace|permission required|requires permission|allow once|allow always|update available|choose working directory|codex just got an upgrade|hooks need review/gi
out = out.replace(PHRASES, (m) => m.split(' ')[0])
if (out.search(PHRASES) !== -1) {
  throw new Error('contains a prompt phrase')
}
const dir = process.argv[2],
  END = '.\r\n\r\n'
// Cut only after a plain paragraph: no open escape sequence, colour or cursor move.
const cut = (k) => {
  const t = out.slice(0, out.lastIndexOf(END, k - END.length) + END.length)
  if (!t.endsWith(END) || k - t.length > 20_000) {
    throw new Error(`no clean cut near ${k}`)
  }
  return t
}
writeFileSync(`${dir}/agent.txt`, out)
writeFileSync(`${dir}/agent-200k.txt`, cut(200_000))
writeFileSync(`${dir}/agent-60k.txt`, cut(60_000))
console.log('agent text', Buffer.byteLength(out), cut(200_000).length, cut(60_000).length)
