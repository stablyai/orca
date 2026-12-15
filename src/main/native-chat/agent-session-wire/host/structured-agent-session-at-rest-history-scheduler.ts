// Schedules at-rest history refreshes off the open path: settle, cooldown, one flight per chat,
// and one shared bound on concurrent provider transcript reads.

import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'

export const AT_REST_HISTORY_SETTLE_MS = 350
export const AT_REST_HISTORY_COOLDOWN_MS = 3_000
const CONCURRENCY = 4
const MAX_TRACKED_SESSIONS = 256

type SessionState = {
  unwatch: () => void
  timer?: ReturnType<typeof setTimeout>
  flight?: AbortController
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
  now?: () => number
}): { request: (sessionId: string) => void } {
  const now = input.now ?? Date.now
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
    void (async () => {
      let release: (() => void) | undefined
      try {
        release = await permits.acquire(0, flight.signal)
        await input.run(sessionId, flight.signal)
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
        if (state.flight === flight && !flight.signal.aborted) {
          state.flight = undefined
          state.lastEndedAt = now()
          if (state.trailing) {
            state.trailing = false
            request(sessionId)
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
    const cooldownLeft =
      state.lastEndedAt === undefined ? 0 : state.lastEndedAt + AT_REST_HISTORY_COOLDOWN_MS - now()
    const scheduled = state
    state.timer = setTimeout(
      () => start(sessionId, scheduled),
      Math.max(AT_REST_HISTORY_SETTLE_MS, cooldownLeft)
    )
    state.timer.unref?.()
  }

  return { request }
}
