import { describe, expect, it } from 'vitest'
import { KIRO_ACP_DIALECT } from '../acp/acp-dialects/kiro-dialect'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import {
  KIRO_COMPACT_METHOD,
  kiroCompactRequest,
  kiroCompactionRefusal
} from './kiro-session-compaction'

const SESSION = 'sess_d5f31968-8e80-459e-a4c9-12e676170629'

const initialized = (extensionMethods?: readonly string[]): InitializeResponse => ({
  protocolVersion: 1,
  agentCapabilities: { _meta: { kiro: extensionMethods ? { extensionMethods } : {} } }
})

// The frames kiro-cli 3.14.0 sent over ACP for one `_kiro/session/compact` call.
const compactionFrame = (status: string, extra: Record<string, unknown> = {}) => ({
  sessionId: SESSION,
  update: {
    sessionUpdate: 'compaction_update',
    compactionId: '95d57aa2-d506-4418-8263-ca029393a6e5',
    status,
    ...extra
  }
})
const kiroUsageFrame = (usagePercentage: number) => ({
  sessionId: SESSION,
  update: {
    sessionUpdate: 'session_info_update',
    _meta: { kiro: { contextUsage: { usagePercentage, summarizationThreshold: 80 } } }
  }
})

type CompactionStep = { used: unknown } | { row: unknown } | { end: string }

/** Runs one /compact turn and reports the usage, row and ending it produced. */
function compact(frames: unknown[]): CompactionStep[] {
  const lane = new AcpTimelineTranslator({ sessionId: SESSION, dialect: KIRO_ACP_DIALECT })
  lane.openPrompt('compact-1', 4, 'compact:1')
  const events = frames.flatMap((frame) => lane.notification('session/update', frame, 5))
  events.push(...lane.promptResult('compact-1', { stopReason: 'end_turn' }, 6))
  return events.flatMap((event): CompactionStep[] =>
    event.type === 'context.usage'
      ? [{ used: event.usage.used }]
      : event.type === 'item.close'
        ? [{ row: event.body }]
        : event.type === 'turn.end'
          ? [{ end: event.outcome ?? 'interrupted' }]
          : []
  )
}

describe('Kiro session compaction', () => {
  it('reads the compaction frames as one compacted context with Kiro’s own count after it', () => {
    expect(
      compact([
        compactionFrame('in_progress'),
        kiroUsageFrame(2),
        compactionFrame('completed', { summary: [{ type: 'text', text: '## Overview\n…' }] })
      ])
    ).toEqual([
      { used: { kind: 'percentage', percentage: 2, capturedAt: 5 } },
      { row: { kind: 'status', text: 'Context compacted', presentation: 'compaction' } },
      { end: 'success' }
    ])
  })

  it('fails the turn when Kiro reports the compaction failed, though its prompt ends normally', () => {
    expect(
      compact([
        compactionFrame('in_progress'),
        compactionFrame('failed', { error: 'summarization request failed' })
      ])
    ).toEqual([
      {
        row: {
          kind: 'status',
          tone: 'error',
          text: 'Compaction failed: summarization request failed.',
          failure: {
            kind: 'compactionFailed',
            detail: { audience: 'person', text: 'summarization request failed' }
          }
        }
      },
      { end: 'failure' }
    ])
  })

  it('does not fail this compaction on a failure reported for an earlier one', () => {
    const succeeded = [
      { used: { kind: 'percentage', percentage: 2, capturedAt: 5 } },
      { row: { kind: 'status', text: 'Context compacted', presentation: 'compaction' } },
      { end: 'success' }
    ]
    const staleFailure = {
      sessionId: SESSION,
      update: { ...compactionFrame('failed').update, compactionId: 'older' }
    }
    const started = compactionFrame('in_progress')
    const completed = compactionFrame('completed', {
      summary: [{ type: 'text', text: '## Overview\n…' }]
    })
    // Either side of this turn's own start: the stale report names a compaction this turn replaced.
    expect(compact([started, staleFailure, kiroUsageFrame(2), completed])).toEqual(succeeded)
    expect(compact([staleFailure, started, kiroUsageFrame(2), completed])).toEqual(succeeded)
  })

  it('fails the turn on a failure reported before the agent reports any start', () => {
    expect(
      compact([compactionFrame('failed', { error: 'summarization request failed' })])
    ).toContainEqual({ end: 'failure' })
  })

  it('requests compaction only from an engine that advertises the method', () => {
    expect(kiroCompactRequest(initialized(['_kiro/session/context']), SESSION)).toBeNull()
    expect(kiroCompactRequest(initialized(), SESSION)).toBeNull()
    expect(kiroCompactRequest(initialized([KIRO_COMPACT_METHOD]), SESSION)).toEqual({
      method: '_kiro/session/compact',
      params: { sessionId: SESSION },
      timeoutMs: 600_000
    })
  })

  it('reads `success: false` as Kiro declining to compact', () => {
    expect(kiroCompactionRefusal({ success: false })).toBe('Kiro did not compact this chat')
    expect(kiroCompactionRefusal({ success: true })).toBeUndefined()
    expect(kiroCompactionRefusal(null)).toBeUndefined()
  })
})
