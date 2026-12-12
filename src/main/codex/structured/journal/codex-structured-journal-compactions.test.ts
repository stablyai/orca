import { describe, expect, it } from 'vitest'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { CodexJournalCompactions } from './codex-structured-journal-compactions'

const THREAD = 'thread-1'
const TURN = 'turn-compact'

function usage(last: number, total: number) {
  return {
    turnId: TURN,
    tokenUsage: { last: { totalTokens: last }, total: { totalTokens: total } }
  }
}

const item = { turnId: TURN, item: { type: 'contextCompaction', id: 'c1' } }

function compactionBodies(reports: (readonly [number, number])[]): unknown[] {
  const bodies: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the compactions writer calls only appendItem and publish
  const sink = {
    appendItem: (_identity: unknown, body: unknown) => bodies.push(body),
    publish: () => {}
  } as unknown as StructuredAgentSessionEventSink
  const compactions = new CodexJournalCompactions(
    sink,
    () => TURN,
    () => ({ turnScope: { kind: 'thread' } }),
    () => {}
  )
  compactions.observeUsage(THREAD, usage(22875, 22875))
  compactions.handle({ threadId: THREAD, method: 'item/started', params: item })
  for (const [last, total] of reports) {
    compactions.observeUsage(THREAD, usage(last, total))
  }
  compactions.handle({ threadId: THREAD, method: 'item/completed', params: item })
  return bodies
}

describe('Codex compaction sizes', () => {
  // Captured from codex app-server 0.172.0 running thread/compact/start on a one-turn thread.
  it('reads before from the size reported before the item and after from the no-spend restatement', () => {
    // The summarization request spends tokens; its size is not the compacted context.
    const bodies = compactionBodies([
      [22875, 22875],
      [23284, 46159],
      [26085, 46159]
    ])
    expect(bodies).toEqual([
      {
        kind: 'status',
        text: 'Context compacted',
        presentation: 'compaction',
        compaction: {
          evidence: { provider: 'Codex', measurement: 'usage' },
          tokensBefore: 22875,
          tokensAfter: 26085
        }
      }
    ])
  })

  // A remote compaction spends nothing: its one report is the new size.
  it('reads a lone report that spends nothing as the size after', () => {
    expect(compactionBodies([[29411, 22875]])).toEqual([
      expect.objectContaining({
        compaction: {
          evidence: { provider: 'Codex', measurement: 'usage' },
          tokensBefore: 22875,
          tokensAfter: 29411
        }
      })
    ])
  })

  it('leaves after unknown when Codex restates no size', () => {
    expect(compactionBodies([[23284, 46159]])).toEqual([
      expect.objectContaining({
        compaction: { evidence: { provider: 'Codex', measurement: 'usage' }, tokensBefore: 22875 }
      })
    ])
  })
})
