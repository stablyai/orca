// Schedules at-rest history refreshes off the open path: settle, cooldown, one flight per chat,
// and one shared bound on concurrent provider transcript reads.

import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'

const SETTLE_MS = 350
const COOLDOWN_MS = 3_000
const CONCURRENCY = 4
const MAX_TRACKED_SESSIONS = 256

type SessionState = {
  unwatch: () => void
  timer?: ReturnType<typeof setTimeout>
  flight?: AbortController
  waiting?: boolean
  trailing: boolean
  lastEndedAt?: number
}

function cancel(state: SessionState): void {
  clearTimeout(state.timer)
  state.timer = undefined
  state.flight?.abort(new Error('session-closed-or-replaced'))
  state.unwatch()
}

export function createStructuredAgentSessionAtRestHistoryScheduler(input: {
  run: (sessionId: string, signal: AbortSignal) => Promise<void>
  /** Calls `closed` when the conversation closes or the host stops; returns the release. */
  watchClose: (sessionId: string, closed: () => void) => () => void
  logger: () => StructuredAgentSessionLogger
}): { request: (sessionId: string) => void; cancelPending: (sessionId: string) => void } {
  const permits = new PrioritySemaphore(CONCURRENCY)
  const states = new BoundedMap<string, SessionState>({
    maxEntries: MAX_TRACKED_SESSIONS,
    onEvict: cancel
  })

  const forget = (sessionId: string, state: SessionState): void => {
    cancel(state)
    if (states.peek(sessionId) === state) {
      states.delete(sessionId)
    }
  }

  const start = (sessionId: string, state: SessionState): void => {
    state.timer = undefined
    const flight = new AbortController()
    state.flight = flight
    state.waiting = true
    void (async () => {
      let release: (() => void) | undefined
      try {
        release = await permits.acquire(0, flight.signal)
        state.waiting = false
        flight.signal.throwIfAborted()
        // A close frees the permit at once, even while a provider read is still out.
        await waitForPromiseWithSignal(input.run(sessionId, flight.signal), flight.signal)
      } catch (error) {
        if (!flight.signal.aborted) {
          input.logger().warn('refreshing external provider history failed', {
            scope: 'open-at-rest-history-reconcile',
            sessionId,
            error
          })
        }
      } finally {
        release?.()
        if (state.flight === flight) {
          state.waiting = false
          if (!flight.signal.aborted) {
            state.flight = undefined
            state.lastEndedAt = Date.now()
            if (state.trailing) {
              state.trailing = false
              request(sessionId)
            }
          }
        }
      }
    })()
  }

  const request = (sessionId: string): void => {
    let state = states.get(sessionId)
    if (!state) {
      const created: SessionState = { trailing: false, unwatch: () => {} }
      states.set(sessionId, created)
      created.unwatch = input.watchClose(sessionId, () => forget(sessionId, created))
      // A host that already stopped reports the close while it is being watched.
      if (states.peek(sessionId) !== created) {
        return
      }
      state = created
    }
    if (state.flight) {
      state.trailing = true
      return
    }
    if (state.timer) {
      return
    }
    const sinceEnd = state.lastEndedAt === undefined ? COOLDOWN_MS : Date.now() - state.lastEndedAt
    const scheduled = state
    // A clock stepped back still waits at most one cooldown.
    const delay = Math.min(COOLDOWN_MS, Math.max(SETTLE_MS, COOLDOWN_MS - sinceEnd))
    state.timer = setTimeout(() => start(sessionId, scheduled), delay)
    state.timer.unref?.()
  }

  const cancelPending = (sessionId: string): void => {
    const state = states.peek(sessionId)
    if (!state) {
      return
    }
    clearTimeout(state.timer)
    state.timer = undefined
    state.trailing = false
    if (state.waiting && state.flight) {
      const queued = state.flight
      state.flight = undefined
      state.waiting = false
      queued.abort(new Error('session-viewer-hidden'))
    }
    if (!state.flight && state.lastEndedAt === undefined) {
      forget(sessionId, state)
    }
  }

  return { request, cancelPending }
}
