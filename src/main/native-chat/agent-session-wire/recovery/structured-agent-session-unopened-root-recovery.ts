// Bounded startup recovery for unopened chats whose current epoch still has a running root turn.

import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import * as rootAttempt from './structured-agent-session-unopened-root-attempt'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionConversationOpenDeps } from '../host/structured-agent-session-conversation-open'
import { unopenedRelays, type MissingRelayProbe } from './structured-agent-session-unopened-relays'
import * as retryPolicy from './structured-agent-session-recovery-retry'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'
import { readRunningRootCandidateSessions } from './structured-agent-session-usage-limit-chain'

const UNINDEXED_POINT_FALLBACK_LIMIT = 8
const RECOVERY_CONCURRENCY = 2
type Flight = { tokens: Set<string | null>; handle?: string }

export type UnopenedRootRecoveryDeps = {
  openDeps: StructuredAgentSessionConversationOpenDeps
  store: Pick<
    StructuredAgentSessionHostDeps['store'],
    | 'getConversation'
    | 'isSessionTabVisible'
    | 'isSessionInBackground'
    | 'listVisibleSessionIds'
    | 'listBackgroundSessionIds'
  >
  now?: () => number
  onRecordsChanged?: StructuredAgentSessionHostDeps['store']['onRecordsChanged']
  hasUnreconciled?: () => boolean
  onExternalCommit?: (id: string) => void
  sessions: ReadonlyMap<string, unknown>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  reconcileLeases: () => Promise<boolean>
  onRecovered: (sessionId: string) => void
  logger: StructuredAgentSessionHostDeps['logger']
}

export type UnopenedRootRecovery = {
  schedule: (ids?: readonly string[]) => void
  recoverNow: (ids?: readonly string[]) => Promise<void>
  tick: () => void
  mark: (sessionId: string) => void
  committed: (change: { sessionId: string; ownerToken?: string }) => void
  clear: (sessionId: string) => void
  dispose: () => void
}

/** Recovers unopened running roots after lease reconciliation without spawning or blocking startup. */
export function createUnopenedRootRecovery(deps: UnopenedRootRecoveryDeps): UnopenedRootRecovery {
  let disposed = false
  let running: Promise<void> | null = null
  let rerun = false
  const dirtyIds = new Set<string>()
  const unindexedTail = new Set<string>()
  const inFlight = new Map<string, Flight>()
  const observations = new Map<string, string>()
  const delayed = new Map<string, retryPolicy.RecoveryRetry>()
  const polls = new Map<string, MissingRelayProbe>()
  const classifying = new Set<string>()
  let leaseRetry: retryPolicy.RecoveryRetry | undefined
  let classificationRetry: retryPolicy.RecoveryRetry | undefined
  let leaseUnreconciled = false
  const now = deps.now ?? Date.now
  const db = deps.openDeps.journalDatabase
  const relays = unopenedRelays(now, (id, probe) => {
    if (!probe) {
      return schedule([id], true)
    }
    polls.set(id, probe)
    tick()
  })
  const eligible = (id: string) =>
    !disposed && !deps.sessions.has(id) && isUsageLimitChatOpen(deps.store, id)
  const observe = (id: string) => rootAttempt.rootOwnerObservation(deps.store.getConversation(id))
  const mark = (id: string): void => {
    if (!disposed) {
      clear(id)
      dirtyIds.add(id)
    }
  }

  const warn = (error: unknown, sessionId?: string) => {
    const fields = { scope: 'unopened-root-recovery', sessionId, error }
    deps.logger.warn('recovering an unopened running root failed', fields)
  }
  const hasExternalCommit = (attempt?: Flight) =>
    attempt && [...attempt.tokens].some((token) => token !== attempt.handle)
  const queues = [dirtyIds, unindexedTail, classifying, inFlight, observations, delayed, polls]
  const clear = (id: string): void => {
    if (hasExternalCommit(inFlight.get(id))) {
      deps.onExternalCommit?.(id)
    }
    polls.get(id)?.finish()
    queues.forEach((queue) => queue.delete(id))
    relays.clear(id)
  }

  const recoverOne = async (sessionId: string): Promise<void> => {
    const retry = delayed.get(sessionId)
    const probe = polls.get(sessionId)
    polls.delete(sessionId)
    delayed.delete(sessionId)
    relays.clear(sessionId)
    if (!eligible(sessionId) || dirtyIds.has(sessionId)) {
      probe?.finish()
      return
    }
    const attempt: Flight = { tokens: new Set() }
    inFlight.set(sessionId, attempt)
    observations.set(sessionId, observe(sessionId))
    const current = () => eligible(sessionId) && inFlight.get(sessionId) === attempt
    let parked = false
    try {
      const onError = (error: unknown) => {
        if (current() && !retry) {
          warn(error, sessionId)
        }
        return retryPolicy.isPermanentJournalFailure(error) ? undefined : ('retry' as const)
      }
      const recover = rootAttempt.recoverUnopenedRoot(deps, sessionId, {
        current,
        observed: (token) => {
          attempt.handle = token
        },
        warn: (error) => warn(error, sessionId),
        retry: Boolean(retry)
      })
      const outcome = await recover.catch(onError)
      const result = outcome === 'retry' && probe ? probe.retry : outcome
      if (!result || !current()) {
        return
      }
      parked = result === 'parked' || typeof result === 'object'
      if (typeof result === 'object') {
        const { instance, relayId } = result
        const poll = result.kept || instance === probe?.retry.instance
        relays.park(sessionId, instance, relayId, poll)
        if (!poll) {
          delayed.set(sessionId, retryPolicy.deferRecovery(now(), retry))
        }
      } else if (result === 'recovered') {
        deps.onRecovered(sessionId)
      } else if (result === 'retry') {
        delayed.set(sessionId, retryPolicy.deferRecovery(now(), retry))
      }
    } finally {
      probe?.finish()
      if (inFlight.get(sessionId) === attempt) {
        if (hasExternalCommit(attempt) && eligible(sessionId)) {
          mark(sessionId)
        }
        inFlight.delete(sessionId)
      }
      if (!parked && !delayed.has(sessionId)) {
        observations.delete(sessionId)
      }
    }
  }

  const runBatch = async (): Promise<void> => {
    const at = now()
    if ((leaseRetry?.due ?? at) > at) {
      return
    }
    let ready: string[] = []
    for (const [id, retry] of delayed) {
      if (!eligible(id)) {
        clear(id)
      } else if (retry.due <= at) {
        ready.push(id)
      }
    }
    if (!classificationRetry || classificationRetry.due <= at) {
      const unloaded = [...new Set([...unindexedTail, ...dirtyIds])].filter(eligible)
      unindexedTail.clear()
      dirtyIds.clear()
      unloaded.forEach((id) => classifying.add(id))
    }
    if (!classifying.size && !ready.length && !polls.size) {
      return
    }
    const hadUnreconciled = (leaseUnreconciled = deps.hasUnreconciled?.() === true)
    const reconciled = await Promise.resolve()
      .then(deps.reconcileLeases)
      .catch((error: unknown) => {
        if (!leaseRetry) {
          warn(error)
        }
        return false
      })
    if (!reconciled && !disposed) {
      classifying.forEach((id) => dirtyIds.add(id))
      leaseRetry = retryPolicy.deferRecovery(now(), leaseRetry)
      if (hadUnreconciled && !leaseUnreconciled) {
        leaseRetry.due = now()
      }
      classifying.clear()
    }
    if (disposed || !reconciled) {
      return
    }
    leaseRetry = undefined
    try {
      if (classifying.size) {
        const selected = await readRunningRootCandidateSessions(db, [...classifying])
        const current = (id: string) => classifying.has(id) && eligible(id)
        const ids = (selected ?? [...classifying]).filter(current)
        if (selected === null) {
          ids.splice(UNINDEXED_POINT_FALLBACK_LIMIT).forEach((id) => unindexedTail.add(id))
        }
        ready = ready.concat(ids)
        classificationRetry = undefined
      }
    } catch (error) {
      if (!classificationRetry) {
        warn(error)
      }
      classificationRetry = retryPolicy.deferRecovery(now(), classificationRetry)
      classifying.forEach((id) => dirtyIds.add(id))
    } finally {
      classifying.clear()
    }
    await mapWithConcurrency([...polls.keys(), ...ready], RECOVERY_CONCURRENCY, recoverOne)
  }

  const drain = async (): Promise<void> => {
    try {
      do {
        rerun = false
        await runBatch()
      } while (!disposed && rerun)
    } finally {
      running = null
    }
  }

  const tick = (): void => {
    relays.tick()
    const runnable = dirtyIds.size || unindexedTail.size || delayed.size || polls.size
    if (!disposed && !running && runnable && !db.readOnly) {
      running = Promise.resolve().then(drain)
    }
  }

  const schedule = (ids?: readonly string[], relayWake = false): void => {
    if (disposed || db.readOnly || ids?.length === 0) {
      return
    }
    for (const id of ids ?? openUsageLimitChats(deps.store)) {
      if (relayWake || (!delayed.has(id) && !observations.has(id))) {
        mark(id)
      }
    }
    rerun = true
    tick()
  }

  const stopRecords = deps.onRecordsChanged?.((ids) => {
    for (const id of ids) {
      if (!eligible(id)) {
        clear(id)
      } else if (observations.has(id) && observations.get(id) !== observe(id)) {
        mark(id)
        rerun = true
      }
    }
    if (leaseUnreconciled && ids.length && deps.hasUnreconciled?.() === false) {
      leaseUnreconciled = false
      rerun = true
      if (leaseRetry) {
        leaseRetry.due = now()
      }
    }
    if (rerun) {
      tick()
    }
  })
  return {
    schedule,
    tick,
    mark,
    committed: ({ sessionId, ownerToken }) => {
      if (!eligible(sessionId)) {
        return
      }
      const attempt = inFlight.get(sessionId)
      if (attempt) {
        attempt.tokens.add(ownerToken ?? null)
      } else {
        deps.onExternalCommit?.(sessionId)
        mark(sessionId)
      }
    },
    recoverNow: async (ids) => {
      schedule(ids)
      await running
    },
    clear,
    dispose: () => {
      disposed = true
      polls.forEach((probe) => probe.finish())
      queues.forEach((queue) => queue.clear())
      relays.dispose()
      stopRecords?.()
    }
  }
}
