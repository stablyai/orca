import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexSilentTurnWatch, type CodexSilentTurnSession } from './codex-silent-turn-watch'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

function createPerfSession(): CodexSilentTurnSession {
  return {
    threadId: 'thread-1',
    fence: 1,
    acquisitionGeneration: 'gen-1',
    ended: false,
    activeTurnIds: new Set<string>(),
    abortedTurnIds: new Set<string>(),
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      pid: 1,
      closed: false,
      request: async () => ({}),
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => true
    },
    prompts: { sizes: { prompts: 0, journalBindings: 0 } }
  }
}

describe('codex silent-turn watch performance contracts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('allocates O(1) timers across 100/1,000 deltas and cleans up zero timers/listeners at N=100 and N=1,000', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    for (const count of [100, 1_000]) {
      const session = createPerfSession()
      const watch = createCodexSilentTurnWatch({
        sessionId: `sess-${count}`,
        session: () => session,
        isCurrent: () => !session.ended,
        budgetMs: 60_000
      })

      session.activeTurnIds?.add('turn-stream')
      watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-stream' } })
      const beforeDeltas = setTimeoutSpy.mock.calls.length
      for (let i = 0; i < count; i++) {
        watch.observeNotification('thread-1', 'item/agentMessage/delta', {
          turnId: 'turn-stream',
          delta: 'chunk'
        })
      }
      expect(setTimeoutSpy.mock.calls.length).toBe(beforeDeltas)
      session.activeTurnIds?.delete('turn-stream')
      watch.observeNotification('thread-1', 'turn/completed', {
        turn: { id: 'turn-stream', status: 'completed' }
      })

      for (let i = 0; i < count; i++) {
        const turnId = `turn-${i}`
        session.activeTurnIds?.add(turnId)
        watch.observeNotification('thread-1', 'turn/started', { turn: { id: turnId } })
        if (i % 2 === 0) {
          session.activeTurnIds?.delete(turnId)
          watch.observeNotification('thread-1', 'turn/completed', {
            turn: { id: turnId, status: 'completed' }
          })
        } else {
          watch.noteExplicitStop(turnId)
          session.activeTurnIds?.delete(turnId)
          watch.observeNotification('thread-1', 'turn/completed', {
            turn: { id: turnId, status: 'interrupted' }
          })
        }
      }
      expect(vi.getTimerCount()).toBe(0)

      session.activeTurnIds?.add('turn-stall')
      watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-stall' } })
      await vi.advanceTimersByTimeAsync(60_000)
      for (let i = 0; i < count; i++) {
        const ac = new AbortController()
        const wait = watch.waitUntilSteerGateClears(ac.signal)
        ac.abort(new Error('cancelled'))
        await expect(wait).rejects.toThrow('cancelled')
      }
      watch.dispose()
      expect(vi.getTimerCount()).toBe(0)
    }
    setTimeoutSpy.mockRestore()
  })

  it('bounds acknowledged targeted stops that never complete and never scans turns per frame', async () => {
    for (const count of [100, 1_000]) {
      const session = createPerfSession()
      let resolveInterrupt: ((outcome: { cancelled: true }) => void) | null = null
      const interruptTurn = vi.fn(
        () =>
          new Promise<{ cancelled: true }>((resolve) => {
            resolveInterrupt = resolve
          })
      )
      const watch = createCodexSilentTurnWatch({
        sessionId: `sess-${count}`,
        session: () => session,
        isCurrent: () => !session.ended,
        budgetMs: 10_000,
        confirmMs: 5_000,
        interruptTurn
      })
      for (let i = 0; i < count; i++) {
        const turnId = `stopped-${i}`
        session.activeTurnIds?.add(turnId)
        watch.observeNotification('thread-1', 'turn/started', { turn: { id: turnId } })
        expect(watch.noteExplicitStop(turnId)).toBeNull()
        session.activeTurnIds?.delete(turnId)
      }
      expect(watch.trackedTurnCounts()).toEqual({ running: 0, stopped: 64 })
      expect(vi.getTimerCount()).toBe(0)

      session.activeTurnIds?.add('live')
      watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'live' } })
      const values = vi.spyOn(Map.prototype, 'values')
      const keys = vi.spyOn(Map.prototype, 'keys')
      for (let i = 0; i < count; i++) {
        watch.observeNotification('thread-1', 'thread/status/changed', {
          status: { type: 'active' }
        })
        watch.observeNotification('thread-1', 'item/agentMessage/delta', { delta: 'x' })
      }
      expect(values).not.toHaveBeenCalled()
      expect(keys).not.toHaveBeenCalled()
      values.mockRestore()
      keys.mockRestore()

      // A late completion retires its tombstone without touching the live turn.
      watch.observeNotification('thread-1', 'turn/completed', {
        turn: { id: `stopped-${count - 1}`, status: 'interrupted' }
      })
      expect(watch.trackedTurnCounts()).toEqual({ running: 1, stopped: 63 })

      // A failed Stop re-arms the same turn.
      watch.noteExplicitStop('live')
      expect(vi.getTimerCount()).toBe(0)
      watch.resumeAfterFailedStop('live')
      expect(watch.trackedTurnCounts()).toEqual({ running: 1, stopped: 63 })
      expect(vi.getTimerCount()).toBe(1)

      // Stop during recovery shares the in-flight interrupt and releases held steers.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(interruptTurn).toHaveBeenCalledTimes(1)
      expect(watch.holdsSteers()).toBe(true)
      const shared = watch.noteExplicitStop('live')
      expect(shared).not.toBeNull()
      resolveInterrupt!({ cancelled: true })
      await expect(shared).resolves.toEqual({ cancelled: true })
      expect(watch.holdsSteers()).toBe(false)
      expect(watch.trackedTurnCounts()).toEqual({ running: 0, stopped: 64 })

      watch.dispose()
      expect(watch.trackedTurnCounts()).toEqual({ running: 0, stopped: 0 })
      expect(vi.getTimerCount()).toBe(0)
    }
  })
})
