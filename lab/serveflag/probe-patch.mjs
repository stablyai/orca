// LAB ONLY. node probe-patch.mjs <repo root>: lets the server note each output block and garbage collection. The same change for every build.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(
  process.argv[2],
  'src/main/runtime/rpc/methods/terminal/terminal-multiplex-frame-delivery.ts'
)
let s = readFileSync(file, 'utf8')
const swap = (a, b) => {
  if (s.split(a).length !== 2) {
    throw new Error(`not found once: ${a}`)
  }
  s = s.replace(a, () => b)
}
swap(
  'export function installMultiplexFrameDelivery(',
  `const probeRows = new Float64Array(6 * 300_000)
let probeAt = 0
const probeGc: number[][] = []
const probeNow = (): number => Number(process.hrtime.bigint()) / 1e6
function probeNote(stream: any, bytes: number, code: number): void {
  if (probeAt === 0) {
    const { PerformanceObserver, performance } = process.getBuiltinModule('node:perf_hooks')
    const base = probeNow() - performance.now()
    new PerformanceObserver((list: any) => {
      for (const e of list.getEntries()) probeGc.push([base + e.startTime, e.duration, e.detail.kind])
    }).observe({ entryTypes: ['gc'] })
    process.on('SIGUSR2', () => {
      const fs = process.getBuiltinModule('node:fs')
      const name = '/tmp/serveprobe-' + process.pid
      fs.writeFileSync(name + '.tmp', JSON.stringify({ rows: Array.from(probeRows.subarray(0, probeAt)), gc: probeGc }))
      fs.renameSync(name + '.tmp', name + '.json')
    })
  }
  if (probeAt < probeRows.length) {
    probeRows.set([probeNow(), stream.streamId, bytes, stream.ackInFlightBytes, stream.ackPendingOutputBytes, code], probeAt)
    probeAt += 6
  }
}
export function installMultiplexFrameDelivery(`
)
swap(
  `        appendAckPendingOutput(stream, chunk, ackPendingOutputBudgetBytes(state, stream))
      )
`,
  `        appendAckPendingOutput(stream, chunk, ackPendingOutputBudgetBytes(state, stream))
      )
      probeNote(stream, chunk.bytes.byteLength, stream.ackPendingOutputOverflowed ? 2 : 1)
`
)
swap(
  `    state.sendAckGatedOutput(stream, chunk)
  }`,
  `    state.sendAckGatedOutput(stream, chunk)
    probeNote(stream, chunk.bytes.byteLength, 0)
  }`
)
writeFileSync(file, s)
