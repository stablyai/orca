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
  store: Pick<
    StructuredAgentSessionHostDeps['store'],
    | 'getConversation'
    | 'isSessionTabVisible'
    | 'isSessionInBackground'
    | 'listVisibleSessionIds'
    | 'listBackgroundSessionIds'
  >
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
  let rerunAll = false
  const pendingIds = new Set<string>()
  const dirtyIds = new Set<string>()
  const candidates = new Set<string>()
  const unindexedTail = new Set<string>()
  const inFlight = new Map<string, Set<string | null>>()
  const settledRoots = new Map<string, string>()

  const eligible = (id: string) =>
    !disposed && !deps.sessions.has(id) && isUsageLimitChatOpen(deps.store, id)

  const mark = (id: string): void => {
    if (!disposed) {
      settledRoots.delete(id)
      dirtyIds.add(id)
    }
  }

  const pickCandidates = async (unloaded: readonly string[]): Promise<string[]> => {
    const db = deps.openDeps.journalDatabase
    const indexed = await readRunningRootCandidateSessions(db, unloaded)
    if (disposed || indexed !== null) {
      return indexed ?? []
    }
    for (const id of unloaded.slice(UNINDEXED_POINT_FALLBACK_LIMIT)) {
      unindexedTail.add(id)
    }
    const matched: string[] = []
    for (const id of unloaded.slice(0, UNINDEXED_POINT_FALLBACK_LIMIT)) {
      if (!eligible(id)) {
        continue
      }
      const epoch = await db.sessionEpoch(id)
      if (epoch && (await journalSqlReads(db.readers, id).runningTurn({ root: true }))) {
        matched.push(id)
      }
    }
    return matched
  }

  const recoverOne = async (sessionId: string): Promise<void> => {
    if (!eligible(sessionId)) {
      candidates.delete(sessionId)
      return
    }
    const tokens = new Set<string | null>()
    inFlight.set(sessionId, tokens)
    const current = () => eligible(sessionId) && inFlight.get(sessionId) === tokens
    let handle: string | undefined
    try {
      await deps.serialize(sessionId, async () => {
        if (!current()) {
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
          candidates.delete(sessionId)
          return
        }
        const turn = await journalSqlReads(db.readers, sessionId).runningTurn({ root: true })
        if (!turn) {
          candidates.delete(sessionId)
          return
        }
        const rootKey = `${epoch}:${turn.item.itemId}`
        if (!current() || settledRoots.get(sessionId) === rootKey) {
          candidates.delete(sessionId)
          return
        }
        const opened = await openStructuredAgentSessionConversationJournal(deps.openDeps, view, {
          skipStaleOnIncomplete: true
        })
        if (!opened.incomplete) {
          handle = opened.session.journal.observationHandle()
        }
        try {
          await opened.session.journal.close()
        } finally {
          if (current() && !opened.incomplete) {
            candidates.delete(sessionId)
            if (!dirtyIds.has(sessionId)) {
              settledRoots.set(sessionId, rootKey)
            }
            deps.onRecovered(sessionId)
          }
        }
      })
    } catch (error) {
      deps.logger.warn('recovering an unopened running root failed', {
        scope: 'unopened-root-recovery',
        sessionId,
        error
      })
    } finally {
      if (inFlight.get(sessionId) === tokens) {
        inFlight.delete(sessionId)
        if (eligible(sessionId) && [...tokens].some((token) => token !== handle)) {
          mark(sessionId)
        }
      }
    }
  }

  const runBatch = async (): Promise<void> => {
    const unloaded = [...new Set([...unindexedTail, ...dirtyIds])].filter(eligible)
    unindexedTail.clear()
    dirtyIds.clear()
    for (const id of candidates) {
      if (!eligible(id)) {
        candidates.delete(id)
      }
    }
    if (!unloaded.length && !candidates.size) {
      return
    }
    try {
      if ((await deps.reconcileLeases()) && !disposed) {
        for (const id of unloaded) {
          candidates.delete(id)
        }
        for (const id of unloaded.length ? await pickCandidates(unloaded) : []) {
          if (eligible(id)) {
            candidates.add(id)
          }
        }
        await mapWithConcurrency([...candidates], RECOVERY_CONCURRENCY, recoverOne)
        return
      }
    } catch (error) {
      deps.logger.warn('unopened running-root recovery batch failed', {
        scope: 'unopened-root-recovery',
        error
      })
    }
    unloaded.filter(eligible).forEach((id) => dirtyIds.add(id))
  }

  const drain = async (): Promise<void> => {
    try {
      do {
        if (rerunAll) {
          openUsageLimitChats(deps.store).forEach((id) => dirtyIds.add(id))
        }
        pendingIds.forEach((id) => {
          unindexedTail.delete(id)
          dirtyIds.add(id)
        })
        rerunAll = false
        pendingIds.clear()
        await runBatch()
      } while (!disposed && (rerunAll || pendingIds.size > 0))
    } finally {
      running = null
    }
  }

  const tick = (): void => {
    if (
      !disposed &&
      !running &&
      !deps.openDeps.journalDatabase.readOnly &&
      (rerunAll || pendingIds.size || dirtyIds.size || candidates.size || unindexedTail.size)
    ) {
      running = drain()
    }
  }

  const schedule = (ids?: readonly string[]): void => {
    if (disposed || deps.openDeps.journalDatabase.readOnly || ids?.length === 0) {
      return
    }
    if (ids) {
      ids.forEach((id) => pendingIds.add(id))
    } else {
      rerunAll = true
    }
    tick()
  }

  return {
    schedule,
    tick,
    mark,
    committed: ({ sessionId, ownerToken }) => {
      if (!eligible(sessionId)) {
        return
      }
      const tokens = inFlight.get(sessionId)
      if (tokens) {
        tokens.add(ownerToken ?? null)
      } else {
        mark(sessionId)
      }
    },
    recoverNow: async (ids) => {
      schedule(ids)
      await running
    },
    clear: (id) => {
      dirtyIds.delete(id)
      candidates.delete(id)
      unindexedTail.delete(id)
      pendingIds.delete(id)
      inFlight.delete(id)
      settledRoots.delete(id)
    },
    dispose: () => {
      disposed = true
      rerunAll = false
      pendingIds.clear()
      dirtyIds.clear()
      candidates.clear()
      unindexedTail.clear()
      inFlight.clear()
      settledRoots.clear()
    }
  }
}
