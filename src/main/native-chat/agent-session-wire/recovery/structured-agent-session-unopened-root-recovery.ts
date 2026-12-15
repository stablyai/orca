// Bounded startup recovery for unopened chats whose current epoch still has a running root turn.

import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { isOwnerObservationAtRest } from '../host/structured-agent-session-at-rest-history-refresh'
import {
  openStructuredAgentSessionConversationJournal,
  type StructuredAgentSessionConversationOpenDeps
} from '../host/structured-agent-session-conversation-open'
import { structuredAgentSessionKeptAtOpen } from '../host/structured-agent-session-kept-at-open'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'
import { readRunningRootCandidateSessions } from './structured-agent-session-usage-limit-chain'

const UNINDEXED_POINT_FALLBACK_LIMIT = 8
const RECOVERY_CONCURRENCY = 2

export type UnopenedRootRecoveryDeps = {
  openDeps: StructuredAgentSessionConversationOpenDeps
  store: StructuredAgentSessionHostDeps['store']
  sessions: ReadonlyMap<string, unknown>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  reconcileLeases: () => Promise<boolean>
  logger: StructuredAgentSessionHostDeps['logger']
}

export type UnopenedRootRecovery = {
  schedule: (ids?: readonly string[]) => void
  onRecovered?: (sessionId: string) => void
  retryNeeded?: boolean
  recoverNow: (ids?: readonly string[]) => Promise<void>
  clear: (sessionId: string) => void
  dispose: () => void
}

/** Recovers unopened running roots after lease reconciliation without spawning or blocking startup. */
export function createUnopenedRootRecovery(deps: UnopenedRootRecoveryDeps): UnopenedRootRecovery {
  let disposed = false
  let running: Promise<void> | null = null
  let rerunAll = false
  const pendingIds = new Set<string>()
  const inFlight = new Set<string>()
  // One settled recovery per (sessionId -> epoch:turnItemId), cleared on deletion or newer send.
  const settledRoots = new Map<string, string>()

  const pickCandidates = async (unloaded: readonly string[]): Promise<string[]> => {
    const db = deps.openDeps.journalDatabase
    if (db.readOnly || unloaded.length === 0) {
      return []
    }
    const indexed = await readRunningRootCandidateSessions(db, unloaded)
    if (indexed !== null) {
      return indexed
    }
    // Unindexed fallback: bounded point checks on the current epoch only.
    const matched: string[] = []
    for (const id of unloaded.slice(0, UNINDEXED_POINT_FALLBACK_LIMIT)) {
      if (disposed) {
        break
      }
      const epoch = await db.sessionEpoch(id)
      if (!epoch) {
        continue
      }
      const turn = await journalSqlReads(db.readers, id).runningTurn({ root: true })
      if (turn) {
        matched.push(id)
      }
    }
    return matched
  }

  const recoverOne = async (sessionId: string): Promise<void> => {
    if (disposed || inFlight.has(sessionId) || deps.sessions.has(sessionId)) {
      return
    }
    inFlight.add(sessionId)
    try {
      await deps.serialize(sessionId, async () => {
        if (
          disposed ||
          deps.sessions.has(sessionId) ||
          !isUsageLimitChatOpen(deps.store, sessionId)
        ) {
          return
        }
        const view = deps.store.getConversation(sessionId)
        if (!view || !isOwnerObservationAtRest(view.ownerObservation)) {
          return
        }
        if (await structuredAgentSessionKeptAtOpen(view)) {
          return
        }
        const db = deps.openDeps.journalDatabase
        const epoch = await db.sessionEpoch(sessionId)
        if (!epoch) {
          return
        }
        const turn = await journalSqlReads(db.readers, sessionId).runningTurn({ root: true })
        if (!turn) {
          return
        }
        const rootKey = `${epoch}:${turn.item.itemId}`
        if (settledRoots.get(sessionId) === rootKey) {
          return
        }
        const opened = await openStructuredAgentSessionConversationJournal(deps.openDeps, view, {
          skipStaleOnIncomplete: true
        })
        try {
          if (opened.incomplete) {
            recovery.retryNeeded = true
            return
          }
          settledRoots.set(sessionId, rootKey)
        } finally {
          await opened.session.journal.close()
        }
        if (!disposed) {
          recovery.onRecovered?.(sessionId)
        }
      })
    } catch (error) {
      recovery.retryNeeded = true
      deps.logger.warn('recovering an unopened running root failed', {
        scope: 'unopened-root-recovery',
        sessionId,
        error
      })
    } finally {
      inFlight.delete(sessionId)
    }
  }

  const runBatch = async (ids?: readonly string[]): Promise<void> => {
    if (disposed || !(await deps.reconcileLeases()) || disposed) {
      recovery.retryNeeded = true
      return
    }
    const open = openUsageLimitChats(deps.store)
    const openSet = new Set(open)
    for (const id of settledRoots.keys()) {
      if (!openSet.has(id)) {
        settledRoots.delete(id)
      }
    }
    const scope = ids ? ids.filter((id) => openSet.has(id)) : open
    const unloaded = scope.filter((id) => !deps.sessions.has(id) && !inFlight.has(id))
    if (unloaded.length === 0) {
      return
    }
    const candidates = await pickCandidates(unloaded)
    if (disposed || candidates.length === 0) {
      return
    }
    await mapWithConcurrency(candidates, RECOVERY_CONCURRENCY, recoverOne)
  }

  const drain = async (): Promise<void> => {
    try {
      while (!disposed && (rerunAll || pendingIds.size > 0)) {
        const all = rerunAll
        const next = all ? undefined : [...pendingIds]
        rerunAll = false
        pendingIds.clear()
        await runBatch(next)
      }
    } catch (error) {
      if (!disposed) {
        recovery.retryNeeded = true
        deps.logger.warn('unopened running-root recovery batch failed', {
          scope: 'unopened-root-recovery',
          error
        })
      }
    } finally {
      running = null
    }
  }

  const schedule = (ids?: readonly string[]): void => {
    if (disposed) {
      return
    }
    if (!ids) {
      recovery.retryNeeded = false
      rerunAll = true
    } else {
      for (const id of ids) {
        pendingIds.add(id)
      }
    }
    running ??= drain()
  }

  const recovery: UnopenedRootRecovery = {
    schedule,
    recoverNow: async (ids) => {
      schedule(ids)
      await running
    },
    clear: (sessionId) => {
      settledRoots.delete(sessionId)
    },
    dispose: () => {
      disposed = true
      rerunAll = false
      pendingIds.clear()
      settledRoots.clear()
    }
  }
  return recovery
}
