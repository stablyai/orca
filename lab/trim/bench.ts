// LAB ONLY. One fresh process: 20 terminals with one recording, taken one after another as the service does.
import { readFileSync } from 'node:fs'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import { SessionPendingOutputBuffer } from './session-pending-output'

const [file, name] = process.argv.slice(2)
const { base, text } = JSON.parse(readFileSync(file, 'utf8'))[name]
const blank = new HeadlessEmulator({
  cols: base?.cols ?? 160,
  rows: base?.rows ?? 45,
  scrollback: 1000
} as never)
const start = base ?? blank.getSnapshot()
for (const part of [
  start.rehydrateSequences,
  start.snapshotAnsi,
  start.pendingEscapeTailAnsi ?? ''
]) {
  blank.writeSync(part)
}
blank.writeSync(text)
const checks: { ms: number; trimmed: boolean }[] = []
Object.assign(globalThis, { labChecks: checks })
// The service joins output as it arrives, in pieces.
const pieces = (from: number, to: number): string => {
  let joined = ''
  for (let at = from; at < to; at += 4096) {
    joined += Buffer.from(text.slice(at, Math.min(at + 4096, to))).toString()
  }
  return joined
}
const terminals = Array.from({ length: 20 }, () => {
  const buffer = new SessionPendingOutputBuffer(() => null)
  const half = text.length >> 1
  const records = (from: number, to: number): unknown[] => {
    const list: unknown[] = []
    for (let at = from; at < to; at += 65536) {
      list.push({ kind: 'output', data: pieces(at, Math.min(at + 65536, to)) })
    }
    return list
  }
  const older = { base: structuredClone(start), records: records(0, half), bytes: half }
  const newest = { base: null, records: records(half, text.length), bytes: text.length - half }
  Object.assign(buffer, { older, newest, overflowed: true })
  return buffer
})
const takes: number[] = []
let bytes = 0
for (const terminal of terminals) {
  await new Promise((done) => setTimeout(done, 5))
  const from = performance.now()
  const reply = terminal.take(
    true,
    '',
    (besideBytes) => blank.getSnapshot({ besideBytes } as never),
    true
  )
  bytes += Buffer.byteLength(JSON.stringify(reply))
  takes.push(performance.now() - from)
  if (!reply.overflowTail) {
    throw new Error('no kept output in the reply')
  }
}
console.log(JSON.stringify({ takes, checks, bytes }))
process.exit(0)
