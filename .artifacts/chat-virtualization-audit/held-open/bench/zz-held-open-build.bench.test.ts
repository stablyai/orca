// DISPOSABLE MICRO-BENCHMARK (not for merge): one structural build of a long transcript, with and
// without one kept run id, at 4.5k and 45k rows. Version-agnostic: it passes the kept id both as
// `ownedRuns` (this head) and `carriedDisclosureIds` (0302b92b); base d3e67bf6 ignores both.
// Run from this folder's copy at src/renderer/src/components/native-chat/conversation/slots/:
//   AUDIT_OUT=<dir> npx vitest run --config config/vitest.config.ts --maxWorkers=1 <that path>
import { writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { buildNativeChatTranscript } from './native-chat-transcript-slots'

const SIZES = [4_500, 45_000]
const WARMUP = 5
const RUNS = 31

/** Turns of a prompt, three tool rows (one call each) and an answer: five rows a turn. */
function transcript(rows: number): { messages: NativeChatMessage[]; turnKeys: string[] } {
  const messages: NativeChatMessage[] = []
  const turnKeys: string[] = []
  for (let turn = 0; messages.length < rows; turn += 1) {
    const key = `p${turn}`
    const push = (message: NativeChatMessage) => {
      messages.push(message)
      turnKeys.push(key)
    }
    push({ id: key, role: 'user', source: 'transcript', timestamp: null, blocks: [{ type: 'text', text: `Prompt ${turn}` }] })
    for (let step = 0; step < 3; step += 1) {
      const callId = `c${turn}-${step}`
      push({
        id: `t${turn}-${step}`,
        role: 'assistant',
        source: 'transcript',
        timestamp: null,
        blocks: [
          { type: 'tool-call', name: 'shell', callId, input: { command: `cat ${callId}.log` }, state: 'completed' },
          { type: 'tool-result', callId, output: `${callId} ok` }
        ]
      })
    }
    push({ id: `a${turn}`, role: 'assistant', source: 'transcript', timestamp: null, blocks: [{ type: 'text', text: `Answer ${turn}` }] })
  }
  return { messages: messages.slice(0, rows), turnKeys: turnKeys.slice(0, rows) }
}

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

it('times one structural build', () => {
  const results: unknown[] = []
  for (const size of SIZES) {
    const { messages, turnKeys } = transcript(size)
    // One kept id on a run in the middle of the transcript, as after a page grew it.
    const middle = Math.floor(messages.length / 10) * 5 + 1
    const head = messages[middle]!.id
    const base: NativeChatTranscriptSlotsInput = {
      messages,
      turnKeys,
      liveTurnKey: undefined,
      receipts: new Map(),
      turnStatuses: { active: null, completedByTurn: {} },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: false,
      lifecycleWorking: false
    }
    const kept = {
      ownedRuns: new Map([['kept', { calls: [`c${Math.floor(middle / 5)}-0`] }]]),
      carriedDisclosureIds: new Map([[head, 'kept']])
    }
    // Interleaved run by run, so load drift on the host hits both variants alike.
    const variants = [
      { variant: 'none', input: base, samples: [] as number[] },
      { variant: 'one kept id', input: Object.assign({ ...base }, kept), samples: [] as number[] }
    ]
    for (let run = 0; run < WARMUP + RUNS; run += 1) {
      for (const each of variants) {
        const started = performance.now()
        buildNativeChatTranscript(each.input)
        if (run >= WARMUP) {
          each.samples.push(performance.now() - started)
        }
      }
    }
    for (const { variant, samples } of variants) {
      results.push({
        size,
        variant,
        medianMs: Number(median(samples).toFixed(2)),
        minMs: Number(Math.min(...samples).toFixed(2)),
        samples
      })
    }
  }
  const out = process.env.AUDIT_OUT ?? os.tmpdir()
  writeFileSync(
    path.join(out, 'held-open-build-bench.json'),
    JSON.stringify({ loadAverage: os.loadavg(), cpus: os.cpus().length, results }, null, 2)
  )
}, 600_000)
