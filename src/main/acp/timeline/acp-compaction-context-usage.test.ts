import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import {
  ANTIGRAVITY_ACP_DIALECT,
  ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
} from '../acp-dialects/antigravity-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'session-1'
const update = (value: unknown) => ({ sessionId: SESSION, update: value })
const usage = (used: number) => update({ sessionUpdate: 'usage_update', size: 200000, used })
const reply = (text: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

/** The session/update params an agent sent in a captured exchange. */
function capturedUpdates(name: string): unknown[] {
  const lines = readFileSync(join(import.meta.dirname, '../fixtures', name), 'utf8').trim()
  return lines.split('\n').flatMap((line) => {
    const { message } = JSON.parse(line)
    return message.method === 'session/update' ? [message.params] : []
  })
}

function compact(lane: AcpTimelineTranslator, frames: unknown[]) {
  lane.openPrompt('prompt-1', 1)
  lane.notification('session/update', usage(190000), 2)
  lane.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
  lane.openPrompt('compact-1', 4, 'compact:1')
  const events = frames.flatMap((frame) => lane.notification('session/update', frame, 5))
  events.push(...lane.promptResult('compact-1', { stopReason: 'end_turn' }, 6))
  return events.flatMap((event): unknown[] =>
    event.type === 'context.usage' ? [event.usage.used] : event.type === 'turn.end' ? ['end'] : []
  )
}

const ompLane = () => new AcpTimelineTranslator({ sessionId: SESSION, dialect: OMP_ACP_DIALECT })

describe('ACP compaction context usage', () => {
  it("restates OMP's post-compaction count, which OMP sends without a usage_update", () => {
    expect(compact(ompLane(), capturedUpdates('omp-v18-compact-success.jsonl'))).toEqual([
      { kind: 'estimate', capturedAt: 6, usage: expect.objectContaining({ inputTokens: 17109 }) },
      'end'
    ])
    expect(compact(ompLane(), capturedUpdates('omp-v18-compact-skip.jsonl'))).toEqual(['end'])
  })

  it("marks the count unknown when OMP's reply states no tokens", () => {
    expect(compact(ompLane(), [reply('Compaction complete.')])).toEqual([
      { kind: 'unknown', capturedAt: 6 },
      'end'
    ])
  })

  it('marks the count unknown when the agent reports no usage after compacting', () => {
    const lane = new AcpTimelineTranslator({ sessionId: SESSION, dialect: GENERIC_ACP_DIALECT })
    expect(compact(lane, [reply('Compacted.')])).toEqual([
      { kind: 'unknown', capturedAt: 6 },
      'end'
    ])
  })

  it("keeps the agent's own usage report from the compaction turn", () => {
    const lane = new AcpTimelineTranslator({ sessionId: SESSION, dialect: GENERIC_ACP_DIALECT })
    const used = compact(lane, [usage(12000), reply('Compacted.')])
    expect(used).toEqual([expect.objectContaining({ kind: 'estimate' }), 'end'])
  })

  it('drops agy pre-compaction summarization usage on success and preserves usage on failure or stop', () => {
    for (const dialect of [ANTIGRAVITY_ACP_DIALECT, ANTIGRAVITY_AGY_ORCA_HOME_DIALECT]) {
      const lane = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
      expect(compact(lane, [usage(195000)])).toEqual([{ kind: 'unknown', capturedAt: 6 }, 'end'])

      const failure = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
      expect(
        compact(failure, [
          reply(
            '\n\u26a0 agent executor error: pre-invocation hook: context summarization: Error 500, Message: Upstream failure, Status: INTERNAL, Details: []\n'
          )
        ])
      ).toEqual(['end'])

      const cancelled = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
      cancelled.openPrompt('compact-2', 4, 'compact:2')
      const cancelEvents = [
        ...cancelled.notification('session/update', usage(195000), 5),
        ...cancelled.promptResult('compact-2', { stopReason: 'cancelled' }, 6, 'stop')
      ]
      expect(cancelEvents).toEqual([
        { type: 'turn.end', at: 6, state: 'interrupted', outcome: 'cancellation' }
      ])
    }
  })

  it('classifies agy standalone /compact fallthrough prose as skipped and compaction errors as failed', () => {
    const skippedLane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    skippedLane.openPrompt('compact-1', 4, 'compact:1')
    const skippedEvents = [
      ...skippedLane.notification(
        'session/update',
        reply('`/compact` came through as a regular message.'),
        5
      ),
      ...skippedLane.notification('session/update', usage(17761), 5),
      ...skippedLane.promptResult('compact-1', { stopReason: 'end_turn' }, 6)
    ]
    expect(skippedEvents.some((event) => event.type === 'context.usage')).toBe(false)
    expect(skippedEvents).toMatchObject([
      {
        type: 'item.close',
        body: {
          kind: 'status',
          tone: 'warning',
          text: 'Nothing to compact',
          presentation: 'compaction-skipped'
        }
      },
      { type: 'turn.end', outcome: 'success' }
    ])

    const failedCases = [
      ['\u26a0 context summarization: model overloaded', 'context summarization: model overloaded'],
      ['Agent execution terminated due to error.', 'Agent execution terminated due to error.']
    ] as const
    for (const [text, expectedDetail] of failedCases) {
      const failedLane = new AcpTimelineTranslator({
        sessionId: SESSION,
        dialect: ANTIGRAVITY_ACP_DIALECT
      })
      failedLane.openPrompt('compact-2', 4, 'compact:2')
      const failedEvents = [
        ...failedLane.notification('session/update', reply(text), 5),
        ...failedLane.notification('session/update', usage(195000), 5),
        ...failedLane.promptResult('compact-2', { stopReason: 'end_turn' }, 6)
      ]
      expect(failedEvents.some((event) => event.type === 'context.usage')).toBe(false)
      expect(failedEvents).toMatchObject([
        {
          type: 'item.close',
          body: {
            kind: 'status',
            tone: 'error',
            failure: { detail: { text: expectedDetail } }
          }
        },
        { type: 'turn.end', outcome: 'failure' }
      ])
    }
  })

  it('keeps recorded failure and matching cancellation ahead of agy skipped fallback prose', () => {
    const failedLane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    failedLane.openPrompt('compact-1', 4, 'compact:1')
    const failedEvents = [
      ...failedLane.notification(
        'session/update',
        reply(
          '\n\u26a0 agent executor error: pre-invocation hook: context summarization: Error 500, Message: Upstream failure, Status: INTERNAL, Details: []\n'
        ),
        5
      ),
      ...failedLane.notification('session/update', reply('Could not compact right now.'), 5),
      ...failedLane.notification('session/update', usage(195000), 5),
      ...failedLane.promptResult('compact-1', { stopReason: 'end_turn' }, 6)
    ]
    expect(failedEvents.some((event) => event.type === 'context.usage')).toBe(false)
    expect(failedEvents).toMatchObject([
      { type: 'item.close', body: { kind: 'status', tone: 'error' } },
      { type: 'turn.end', outcome: 'failure' }
    ])

    const cancelledLane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    cancelledLane.openPrompt('compact-2', 4, 'compact:2')
    const cancelledEvents = [
      ...cancelledLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-1',
          status: 'in_progress'
        }),
        5
      ),
      ...cancelledLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-1',
          status: 'cancelled'
        }),
        5
      ),
      ...cancelledLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-old',
          status: 'cancelled'
        }),
        5
      ),
      ...cancelledLane.notification('session/update', reply('Compaction interrupted.'), 5),
      ...cancelledLane.promptResult('compact-2', { stopReason: 'end_turn' }, 6)
    ]
    expect(cancelledEvents).toEqual([
      { type: 'turn.end', at: 6, state: 'interrupted', outcome: 'cancellation' }
    ])
  })

  it('keeps matching compaction completion ahead of agy skipped prose while ignoring stale reports', () => {
    const completedLane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    completedLane.openPrompt('compact-1', 4, 'compact:1')
    const completedEvents = [
      ...completedLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-2',
          status: 'in_progress'
        }),
        5
      ),
      ...completedLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-2',
          status: 'completed'
        }),
        5
      ),
      ...completedLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-old',
          status: 'completed'
        }),
        5
      ),
      ...completedLane.notification('session/update', reply('Compaction finished.'), 5),
      ...completedLane.notification('session/update', usage(195000), 5),
      ...completedLane.promptResult('compact-1', { stopReason: 'end_turn' }, 6)
    ]
    expect(completedEvents).toMatchObject([
      {
        type: 'item.close',
        body: {
          kind: 'status',
          text: 'Context compacted',
          presentation: 'compaction'
        }
      },
      { type: 'context.usage', usage: { used: { kind: 'unknown', capturedAt: 6 } } },
      { type: 'turn.end', outcome: 'success' }
    ])

    const staleLane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    staleLane.openPrompt('compact-2', 4, 'compact:2')
    const staleEvents = [
      ...staleLane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-old',
          status: 'completed'
        }),
        5
      ),
      ...staleLane.notification('session/update', reply('Nothing here to summarize yet.'), 5),
      ...staleLane.notification('session/update', usage(17761), 5),
      ...staleLane.promptResult('compact-2', { stopReason: 'end_turn' }, 6)
    ]
    expect(staleEvents.some((event) => event.type === 'context.usage')).toBe(false)
    expect(staleEvents).toMatchObject([
      {
        type: 'item.close',
        body: {
          kind: 'status',
          tone: 'warning',
          text: 'Nothing to compact',
          presentation: 'compaction-skipped'
        }
      },
      { type: 'turn.end', outcome: 'success' }
    ])
  })

  it('prefers a recorded provider diagnostic over a generic agy error reply', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    lane.openPrompt('compact-1', 4, 'compact:1')
    const events = [
      ...lane.notification(
        'session/update',
        reply(
          '\n\u26a0 agent executor error: pre-invocation hook: context summarization: Error 500, Message: Upstream failure, Status: INTERNAL, Details: []\n'
        ),
        5
      ),
      ...lane.notification('session/update', reply('Agent execution terminated due to error.'), 5),
      ...lane.promptResult('compact-1', { stopReason: 'end_turn' }, 6)
    ]
    expect(events.some((event) => event.type === 'context.usage')).toBe(false)
    expect(events).toMatchObject([
      {
        type: 'item.close',
        body: {
          kind: 'status',
          tone: 'error',
          failure: { detail: { text: 'Google returned an error: Upstream failure' } }
        }
      },
      { type: 'turn.end', outcome: 'failure' }
    ])
  })
})
