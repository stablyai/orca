// Bounded startup recovery for unopened chats whose current epoch still has a running root turn.

import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  recoverUnopenedRoot,
  rootOwnerObservation
} from './structured-agent-session-unopened-root-attempt'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionConversationOpenDeps } from '../host/structured-agent-session-conversation-open'
import { unopenedRelays } from './structured-agent-session-unopened-relays'
import {
  deferRecovery,
  isPermanentJournalFailure,
  type RecoveryRetry
} from './structured-agent-session-recovery-retry'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'
import { readRunningRootCandidateSessions } from './structured-agent-session-usage-limit-chain'

const UNINDEXED_POINT_FALLBACK_LIMIT = 8
const RECOVERY_CONCURRENCY = 2

export type UnopenedRootRecoveryDeps = {
  openDeps: StructuredAgentSessionConversationOpenDeps
  store: Parameters<typeof isUsageLimitChatOpen>[0] &
    Pick<StructuredAgentSessionHostDeps['store'], 'getConversation'>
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
  const candidates = new Set<string>()
  const unindexedTail = new Set<string>()
  const inFlight = new Map<string, Set<string | null>>()
  const observations = new Map<string, string>()
  const delayed = new Map<string, RecoveryRetry>()
  const classifying = new Set<string>()
  let leaseRetry: RecoveryRetry | undefined
  let classificationRetry: RecoveryRetry | undefined
  let leaseUnreconciled = false
  const now = deps.now ?? Date.now
  const relays = unopenedRelays(now, (id) => schedule([id], true))

  const eligible = (id: string) =>
    !disposed && !deps.sessions.has(id) && isUsageLimitChatOpen(deps.store, id)

  const mark = (id: string): void => {
    if (!disposed) {
      clear(id)
      dirtyIds.add(id)
    }
  }

  const warn = (error: unknown, sessionId?: string) =>
    deps.logger.warn('recovering an unopened running root failed', {
      scope: 'unopened-root-recovery',
      sessionId,
      error
    })

  const pickCandidates = async (ids: readonly string[]): Promise<void> => {
    const indexed = await readRunningRootCandidateSessions(deps.openDeps.journalDatabase, ids)
    const current = (id: string) => classifying.has(id) && eligible(id)
    const admitted = indexed ?? ids.slice(0, UNINDEXED_POINT_FALLBACK_LIMIT)
    admitted.filter(current).forEach((id) => candidates.add(id))
    if (indexed === null) {
      ids
        .slice(UNINDEXED_POINT_FALLBACK_LIMIT)
        .filter(current)
        .forEach((id) => unindexedTail.add(id))
    }
  }

  const recoverOne = async (sessionId: string): Promise<void> => {
    const retry = delayed.get(sessionId)
    delayed.delete(sessionId)
    relays.clear(sessionId)
    if (!eligible(sessionId) || dirtyIds.has(sessionId)) {
      return
    }
    const tokens = new Set<string | null>()
    inFlight.set(sessionId, tokens)
    observations.set(sessionId, rootOwnerObservation(deps.store.getConversation(sessionId)))
    const current = () => eligible(sessionId) && inFlight.get(sessionId) === tokens
    let handle: string | undefined
    let parked = false
    try {
      const result = await recoverUnopenedRoot(deps, sessionId, {
        current,
        observed: (token) => {
          handle = token
        },
        warn: (error) => warn(error, sessionId),
        retry: Boolean(retry)
      })
      if (!current() || !result) {
        return
      }
      if (result === 'retry') {
        delayed.set(sessionId, deferRecovery(now(), retry))
      } else if (result === 'parked') {
        parked = true
      } else if (result !== 'recovered') {
        parked = true
        relays.park(sessionId, result.placement, result.kept)
        if (!result.kept) {
          delayed.set(sessionId, deferRecovery(now(), retry))
        }
      } else {
        deps.onRecovered(sessionId)
      }
    } catch (error) {
      if (current()) {
        if (!retry) {
          warn(error, sessionId)
        }
        if (!isPermanentJournalFailure(error)) {
          delayed.set(sessionId, deferRecovery(now(), retry))
        }
      }
    } finally {
      if (inFlight.get(sessionId) === tokens) {
        inFlight.delete(sessionId)
        if (eligible(sessionId) && [...tokens].some((token) => token !== handle)) {
          deps.onExternalCommit?.(sessionId)
          mark(sessionId)
        }
      }
      if (!parked && !delayed.has(sessionId)) {
        observations.delete(sessionId)
      }
    }
  }

  const runBatch = async (): Promise<void> => {
    const at = now()
    if (leaseRetry && leaseRetry.due > at) {
      return
    }
    for (const [id, retry] of delayed) {
      if (!eligible(id)) {
        clear(id)
      } else if (retry.due <= at) {
        candidates.add(id)
      }
    }
    const canClassify = !classificationRetry || classificationRetry.due <= at
    for (const id of canClassify ? [...unindexedTail, ...dirtyIds] : []) {
      if (!eligible(id)) {
        clear(id)
      } else {
        classifying.add(id)
      }
    }
    const ready = [...candidates].filter(eligible)
    candidates.clear()
    if (!classifying.size && !ready.length) {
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
    if (disposed || !reconciled) {
      classifying.clear()
      if (!disposed) {
        ready.filter(eligible).forEach((id) => candidates.add(id))
        leaseRetry = deferRecovery(now(), leaseRetry)
        if (hadUnreconciled && !leaseUnreconciled) {
          leaseRetry.due = now()
        }
      }
      return
    }
    leaseRetry = undefined
    for (const id of classifying) {
      dirtyIds.delete(id)
      unindexedTail.delete(id)
    }
    try {
      if (classifying.size) {
        await pickCandidates([...classifying])
        classificationRetry = undefined
      }
    } catch (error) {
      if (!classificationRetry) {
        warn(error)
      }
      classificationRetry = deferRecovery(now(), classificationRetry)
      classifying.forEach((id) => dirtyIds.add(id))
    } finally {
      classifying.clear()
    }
    const batch = [...new Set([...ready, ...candidates])]
    candidates.clear()
    await mapWithConcurrency(batch, RECOVERY_CONCURRENCY, recoverOne)
  }

  const tick = (): void => {
    relays.tick()
    const runnable = dirtyIds.size || candidates.size || unindexedTail.size || delayed.size
    if (!disposed && !running && runnable && !deps.openDeps.journalDatabase.readOnly) {
      running = Promise.resolve()
        .then(async () => {
          do {
            rerun = false
            await runBatch()
          } while (!disposed && rerun)
        })
        .finally(() => {
          running = null
        })
    }
  }

  const schedule = (ids?: readonly string[], requestedByRelay = false): void => {
    if (disposed || deps.openDeps.journalDatabase.readOnly || ids?.length === 0) {
      return
    }
    for (const id of ids ?? openUsageLimitChats(deps.store)) {
      if (requestedByRelay || (!delayed.has(id) && !observations.has(id))) {
        mark(id)
      }
    }
    rerun = true
    tick()
  }

  const queues = [dirtyIds, candidates, unindexedTail, classifying, inFlight, observations, delayed]
  const clear = (id: string): void => {
    for (const queue of queues) {
      queue.delete(id)
    }
    relays.clear(id)
  }

  const stopRecords = deps.onRecordsChanged?.((ids) => {
    for (const id of ids) {
      if (!eligible(id)) {
        clear(id)
      } else if (
        observations.has(id) &&
        observations.get(id) !== rootOwnerObservation(deps.store.getConversation(id))
      ) {
        mark(id)
        rerun = true
      }
    }
    if (leaseUnreconciled && deps.hasUnreconciled?.() === false) {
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
      const tokens = inFlight.get(sessionId)
      if (tokens) {
        tokens.add(ownerToken ?? null)
      } else if (eligible(sessionId)) {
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
      for (const queue of queues) {
        queue.clear()
      }
      relays.dispose()
      stopRecords?.()
    }
  }
}
