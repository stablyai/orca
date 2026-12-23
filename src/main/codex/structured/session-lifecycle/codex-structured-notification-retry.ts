import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { ReaderPauseHolds } from '../../../jsonl-rpc/reader-pause-holds'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import { runWithCodexHistoricalReplay } from '../launch/codex-auth-retirement'
import type { CodexSession } from './codex-structured-session-state'

const MAX_RETRY_EVENTS = 256
const RETRY_DELAY_MS = 25

type PendingNotification = {
  method: string
  params: unknown
  bytes: number
  observedAt?: number
  dispatchSequenceAtReceipt?: number
  replayed?: boolean
}
type RetryState = {
  connection: CodexAppServerConnection
  events: PendingNotification[]
  bytes: number
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  failed: boolean
}

// The queue reads only these members; translate gets the caller's own session back.
type RetrySession = Pick<CodexSession, 'connection' | 'ended' | 'forceCloseUnexpected'>

export function createCodexStructuredNotificationRetry<Session extends RetrySession>(deps: {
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
  // The journal sink and this queue each pause one connection; reading resumes once both release.
  const readers = new WeakMap<CodexAppServerConnection, ReaderPauseHolds<'journal' | 'retry'>>()
  const reading = (connection: CodexAppServerConnection, owner: 'journal' | 'retry') => {
    let holds = readers.get(connection)
    if (!holds) {
      holds = new ReaderPauseHolds(() => connection)
      readers.set(connection, holds)
    }
    return holds.control(owner)
  }
  // Forgets the queue before resuming, since resuming can hand on frames that queue again.
  const release = (sessionId: string, state: RetryState): void => {
    if (states.get(sessionId) !== state) {
      return
    }
    states.delete(sessionId)
    reading(state.connection, 'retry').resumeReading()
  }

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
        const session = deps.sessionFor(sessionId)
        if (!session || session.connection !== connection || session.ended) {
          fail(sessionId, state, 'notification retry owner is no longer live')
          break
        }
        const admission = runWithCodexHistoricalReplay(session, pending.replayed === true, () =>
          deps.translate(
            sessionId,
            session,
            pending.method,
            pending.params,
            pending.observedAt,
            pending.dispatchSequenceAtReceipt
          )
        )
        if (!admission.accepted) {
          if (admission.reason === 'backpressure') {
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
      if (state.events.length === 0) {
        release(sessionId, state)
      }
    } finally {
      state.running = false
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
    // Drops only this queue's reading hold; a journal hold still keeps reading paused.
    state.events.length = 0
    state.bytes = 0
    release(sessionId, state)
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
    replayed: boolean | undefined
  ): void => {
    const bytes = Buffer.byteLength(JSON.stringify({ method, params }), 'utf8')
    let state = states.get(sessionId)
    if (!state || state.connection !== connection) {
      state = { connection, events: [], bytes: 0, timer: null, running: false, failed: false }
      states.set(sessionId, state)
    }
    if (state.events.length >= MAX_RETRY_EVENTS) {
      fail(sessionId, state, 'notification retry queue overflow')
      return
    }
    state.events.push({
      method,
      params,
      bytes,
      ...(observedAt !== undefined ? { observedAt } : {}),
      ...(dispatchSequenceAtReceipt !== undefined ? { dispatchSequenceAtReceipt } : {}),
      ...(replayed ? { replayed: true } : {})
    })
    state.bytes += bytes
    reading(connection, 'retry').pauseReading()
  }

  return {
    handle: (
      sessionId: string,
      method: string,
      params: unknown,
      observedAt?: number,
      dispatchSequenceAtReceipt?: number,
      replayed?: boolean
    ): CodexJournalTranslationAdmission => {
      const session = deps.sessionFor(sessionId)
      if (!session) {
        return { accepted: true }
      }
      const state = states.get(sessionId)
      if (state && state.events.length > 0) {
        enqueue(
          sessionId,
          state.connection,
          method,
          params,
          observedAt,
          dispatchSequenceAtReceipt,
          replayed
        )
        retry(sessionId, state.connection)
        return { accepted: false, reason: 'backpressure' }
      }
      const admission = runWithCodexHistoricalReplay(session, replayed === true, () =>
        deps.translate(sessionId, session, method, params, observedAt, dispatchSequenceAtReceipt)
      )
      if (!admission.accepted) {
        enqueue(
          sessionId,
          session.connection,
          method,
          params,
          observedAt,
          dispatchSequenceAtReceipt,
          replayed
        )
        retry(sessionId, session.connection)
      }
      return admission
    },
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
      release(sessionId, state)
    },
    /** The journal sink's hold: owed notifications retry before reading resumes. */
    readingControl: (sessionId: string, connection: CodexAppServerConnection) => {
      const journal = reading(connection, 'journal')
      return {
        pauseReading: journal.pauseReading,
        resumeReading: () => {
          journal.resumeReading()
          retry(sessionId, connection)
        }
      }
    }
  }
}

export type CodexStructuredNotificationRetry = ReturnType<
  typeof createCodexStructuredNotificationRetry
>
