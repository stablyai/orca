import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import type { CodexSession } from './codex-structured-session-state'

const MAX_RETRY_EVENTS = 256
const RETRY_DELAY_MS = 25

type PendingNotification = {
  method: string
  params: unknown
  bytes: number
  preparing: boolean
  observedAt?: number
  dispatchSequenceAtReceipt?: number
}
type RetryState = {
  connection: CodexAppServerConnection
  events: PendingNotification[]
  bytes: number
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  pausedForPreparation: boolean
  failed: boolean
}

export function createCodexStructuredNotificationRetry<
  Session extends Pick<CodexSession, 'connection' | 'ended' | 'forceCloseUnexpected'>
>(deps: {
  sessionFor: (sessionId: string) => Session | undefined
  translate: (
    sessionId: string,
    session: Session,
    method: string,
    params: unknown,
    observedAt?: number,
    dispatchSequenceAtReceipt?: number
  ) => CodexJournalTranslationAdmission
}) {
  const states = new Map<string, RetryState>()

  const retry = (sessionId: string, connection: CodexAppServerConnection): void => {
    const state = states.get(sessionId)
    if (!state || state.connection !== connection || state.running) {
      return
    }
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    state.running = true
    try {
      while (state.events.length > 0) {
        const pending = state.events[0]
        if (!pending) {
          break
        }
        if (pending.preparing) {
          state.pausedForPreparation = true
          connection.pauseReading?.()
          break
        }
        const session = deps.sessionFor(sessionId)
        if (!session || session.connection !== connection || session.ended) {
          fail(sessionId, state, 'notification retry owner is no longer live')
          break
        }
        const admission = deps.translate(
          sessionId,
          session,
          pending.method,
          pending.params,
          pending.observedAt,
          pending.dispatchSequenceAtReceipt
        )
        if (!admission.accepted) {
          if (admission.reason === 'backpressure') {
            state.pausedForPreparation = false
            connection.pauseReading?.()
            state.timer = setTimeout(() => {
              state.timer = null
              retry(sessionId, connection)
            }, RETRY_DELAY_MS)
            state.timer.unref?.()
          } else {
            fail(sessionId, state, `notification admission failed (${admission.reason})`)
          }
          break
        }
        state.events.shift()
        state.bytes = Math.max(0, state.bytes - pending.bytes)
      }
    } finally {
      state.running = false
    }
    if (state.events.length === 0 && states.get(sessionId) === state) {
      states.delete(sessionId)
      if (state.pausedForPreparation) {
        connection.resumeReading?.()
      }
    }
  }

  const fail = (sessionId: string, state: RetryState, reason: string): void => {
    if (state.failed) {
      return
    }
    state.failed = true
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    // Unreplayable queues must release paused reads before host recovery.
    state.events.length = 0
    state.bytes = 0
    state.connection.resumeReading?.()
    states.delete(sessionId)
    const session = deps.sessionFor(sessionId)
    if (session?.connection === state.connection) {
      void session.forceCloseUnexpected?.(new Error(reason))
    }
  }

  const enqueue = (
    sessionId: string,
    connection: CodexAppServerConnection,
    method: string,
    params: unknown,
    observedAt: number | undefined,
    dispatchSequenceAtReceipt: number | undefined,
    preparation: Promise<unknown> | null = null
  ): void => {
    const bytes = Buffer.byteLength(JSON.stringify({ method, params }), 'utf8')
    let state = states.get(sessionId)
    if (!state || state.connection !== connection) {
      state = {
        connection,
        events: [],
        bytes: 0,
        timer: null,
        running: false,
        pausedForPreparation: false,
        failed: false
      }
      states.set(sessionId, state)
    }
    if (state.events.length >= MAX_RETRY_EVENTS) {
      fail(sessionId, state, 'notification retry queue overflow')
      return
    }
    const pending: PendingNotification = {
      method,
      params,
      bytes,
      preparing: preparation !== null,
      ...(observedAt !== undefined ? { observedAt } : {}),
      ...(dispatchSequenceAtReceipt !== undefined ? { dispatchSequenceAtReceipt } : {})
    }
    state.events.push(pending)
    state.bytes += bytes
    connection.pauseReading?.()
    if (preparation) {
      void preparation.then((resolved) => {
        if (states.get(sessionId) !== state) {
          return
        }
        pending.params = resolved
        pending.preparing = false
        retry(sessionId, connection)
      })
    }
  }

  return {
    handle: (
      sessionId: string,
      method: string,
      params: unknown,
      observedAt?: number,
      dispatchSequenceAtReceipt?: number,
      preparation: Promise<unknown> | null = null
    ): CodexJournalTranslationAdmission => {
      const session = deps.sessionFor(sessionId)
      if (!session) {
        return { accepted: true }
      }
      const state = states.get(sessionId)
      if (preparation || state?.events.length) {
        const connection = session.connection
        enqueue(
          sessionId,
          connection,
          method,
          params,
          observedAt,
          dispatchSequenceAtReceipt,
          preparation
        )
        retry(sessionId, connection)
        return { accepted: false, reason: 'backpressure' }
      }
      const admission = deps.translate(
        sessionId,
        session,
        method,
        params,
        observedAt,
        dispatchSequenceAtReceipt
      )
      if (!admission.accepted) {
        enqueue(
          sessionId,
          session.connection,
          method,
          params,
          observedAt,
          dispatchSequenceAtReceipt
        )
        retry(sessionId, session.connection)
      }
      return admission
    },
    retry,
    clear: (sessionId: string, connection: CodexAppServerConnection | null): void => {
      const state = states.get(sessionId)
      if (!state || (connection && state.connection !== connection)) {
        return
      }
      if (state.timer) {
        clearTimeout(state.timer)
      }
      state.events.length = 0
      state.bytes = 0
      state.connection.resumeReading?.()
      states.delete(sessionId)
    }
  }
}

export type CodexStructuredNotificationRetry = ReturnType<
  typeof createCodexStructuredNotificationRetry
>
