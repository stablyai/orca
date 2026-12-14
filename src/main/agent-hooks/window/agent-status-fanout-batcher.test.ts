import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_STATUS_SET_BATCH_CHANNEL,
  AGENT_STATUS_SET_CHANNEL,
  createAgentStatusFanoutBatcher,
  type AgentStatusFanoutTarget
} from './agent-status-fanout-batcher'

type SentFrame = [channel: string, payload: unknown]

function createFakeTarget(options?: { throwOnSend?: boolean }): AgentStatusFanoutTarget & {
  destroyed: boolean
  sent: SentFrame[]
} {
  const sent: SentFrame[] = []
  const target = {
    destroyed: false,
    sent,
    isDestroyed: () => target.destroyed,
    send: (channel: string, payload: unknown) => {
      if (options?.throwOnSend) {
        throw new Error('renderer disposed')
      }
      target.sent.push([channel, payload])
    }
  }
  return target
}

describe('AgentStatusFanoutBatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('preserves every distinct prompt, tool-input, permission, and stop transition in exact order without coalescing', () => {
    const batcher = createAgentStatusFanoutBatcher({ flushIntervalMs: 16 })
    const win = createFakeTarget()
    const transitions = [
      { paneKey: 't1:l1', state: 'working', prompt: 'fix tests', seq: 1 },
      { paneKey: 't1:l1', state: 'waiting_for_input', detail: 'tool_input', seq: 2 },
      { paneKey: 't1:l1', state: 'waiting_for_permission', detail: 'permission', seq: 3 },
      { paneKey: 't1:l1', state: 'working', detail: 'resumed', seq: 4 },
      { paneKey: 't1:l1', state: 'done', detail: 'stop', seq: 5 }
    ]

    for (const event of transitions) {
      batcher.enqueue(win, event)
    }

    expect(win.sent).toEqual([])
    expect(batcher.queuedEventCount).toBe(5)
    expect(batcher.hasScheduledFlush).toBe(true)

    vi.advanceTimersByTime(16)

    expect(batcher.queuedEventCount).toBe(0)
    expect(batcher.hasScheduledFlush).toBe(false)
    expect(win.sent).toEqual([[AGENT_STATUS_SET_BATCH_CHANNEL, transitions]])
  })

  it('sends a single event directly on agentStatus:set and flushes synchronously before clear', () => {
    const batcher = createAgentStatusFanoutBatcher({ flushIntervalMs: 16 })
    const win = createFakeTarget()
    const first = { paneKey: 't1:l1', state: 'working', seq: 1 }

    batcher.enqueue(win, first)
    const sentBeforeClear = batcher.flush()
    win.send('agentStatus:clear', { paneKey: 't1:l1' })

    expect(sentBeforeClear).toBe(1)
    expect(batcher.hasScheduledFlush).toBe(false)
    expect(win.sent).toEqual([
      [AGENT_STATUS_SET_CHANNEL, first],
      ['agentStatus:clear', { paneKey: 't1:l1' }]
    ])
  })

  it('reduces per-event fanout IPC sends under burst load across multiple windows', () => {
    const batcher = createAgentStatusFanoutBatcher({ flushIntervalMs: 16, maxBatchSize: 256 })
    const mainWin = createFakeTarget()
    const popoutWin = createFakeTarget()

    for (let i = 0; i < 50; i += 1) {
      batcher.enqueue(mainWin, { paneKey: `t1:l${i}`, state: 'working', seq: i })
      batcher.enqueue(popoutWin, {
        paneKey: `t1:l${i}`,
        state: 'working',
        seq: i,
        observeOnly: true
      })
    }

    vi.advanceTimersByTime(16)

    // 100 individual status events collapse into 2 IPC sends (1 ordered batch per window).
    expect(mainWin.sent).toHaveLength(1)
    expect(popoutWin.sent).toHaveLength(1)
    expect(mainWin.sent[0][0]).toBe(AGENT_STATUS_SET_BATCH_CHANNEL)
    expect(popoutWin.sent[0][0]).toBe(AGENT_STATUS_SET_BATCH_CHANNEL)
    expect(mainWin.sent[0][1]).toHaveLength(50)
    expect(popoutWin.sent[0][1]).toHaveLength(50)
  })

  it('flushes immediately when maxBatchSize is reached so memory stays bounded', () => {
    const batcher = createAgentStatusFanoutBatcher({ flushIntervalMs: 16, maxBatchSize: 3 })
    const win = createFakeTarget()

    batcher.enqueue(win, { paneKey: 'p1', seq: 1 })
    batcher.enqueue(win, { paneKey: 'p2', seq: 2 })
    expect(win.sent).toHaveLength(0)

    batcher.enqueue(win, { paneKey: 'p3', seq: 3 })
    expect(win.sent).toEqual([
      [
        AGENT_STATUS_SET_BATCH_CHANNEL,
        [
          { paneKey: 'p1', seq: 1 },
          { paneKey: 'p2', seq: 2 },
          { paneKey: 'p3', seq: 3 }
        ]
      ]
    ])
    expect(batcher.hasScheduledFlush).toBe(false)
  })

  it('flushes cleanly on dispose without leaking timers and ignores subsequent enqueues', () => {
    const batcher = createAgentStatusFanoutBatcher({ flushIntervalMs: 16 })
    const reentrantTarget: AgentStatusFanoutTarget & { sent: SentFrame[] } = {
      sent: [],
      isDestroyed: () => false,
      send: (channel, payload) => {
        reentrantTarget.sent.push([channel, payload])
        // A re-entrant enqueue during dispose must not re-arm a timer.
        batcher.enqueue(reentrantTarget, { paneKey: 'late', state: 'done' })
      }
    }

    batcher.enqueue(reentrantTarget, { paneKey: 't1:l1', state: 'working' })
    expect(batcher.hasScheduledFlush).toBe(true)

    batcher.dispose()

    expect(reentrantTarget.sent).toEqual([
      [AGENT_STATUS_SET_CHANNEL, { paneKey: 't1:l1', state: 'working' }]
    ])
    expect(batcher.hasScheduledFlush).toBe(false)
    expect(batcher.queuedEventCount).toBe(0)

    // Subsequent enqueues after dispose are dropped without scheduling timers.
    batcher.enqueue(reentrantTarget, { paneKey: 'after-dispose', state: 'done' })
    expect(batcher.hasScheduledFlush).toBe(false)
    expect(batcher.queuedEventCount).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips destroyed or throwing targets during flush without blocking other live windows', () => {
    const batcher = createAgentStatusFanoutBatcher({ flushIntervalMs: 16 })
    const destroyedWin = createFakeTarget()
    const throwingWin = createFakeTarget({ throwOnSend: true })
    const liveWin = createFakeTarget()

    batcher.enqueue(destroyedWin, { paneKey: 'p1', state: 'working' })
    batcher.enqueue(throwingWin, { paneKey: 'p1', state: 'working' })
    batcher.enqueue(liveWin, { paneKey: 'p1', state: 'working' })
    destroyedWin.destroyed = true

    vi.advanceTimersByTime(16)

    expect(destroyedWin.sent).toEqual([])
    expect(liveWin.sent).toEqual([[AGENT_STATUS_SET_CHANNEL, { paneKey: 'p1', state: 'working' }]])
  })
})
