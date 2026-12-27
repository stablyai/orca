import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { OutgrownAccountSwitchOutcome } from '../recovery/structured-agent-session-outgrown-child'
import {
  retireStructuredAgentSessionChildOnOtherAccount,
  type StructuredAgentSessionOutgrownRetirement
} from './structured-agent-session-outgrown-retirement'

type PendingOffAccountEntry = {
  committed: () => boolean
  scheduled: boolean
  retrying: boolean
  recheck: boolean
  transientRetries: number
}

const MAX_TRANSIENT_COMMIT_RETRIES = 2

/** Tracks only chats whose account-switch retirement was deferred (starting, mid-turn, or delivering)
 *  so normal steady-state commits and deliveries pay a single empty-map lookup. */
export function createPendingOffAccountRetirements(input: {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  delivering: (sessionId: string) => boolean
  startingFlight?: (sessionId: string) => boolean
  retire: StructuredAgentSessionOutgrownRetirement
  isDisposed: () => boolean
  logger: StructuredAgentSessionHostDeps['logger']
}) {
  const pending = new Map<string, PendingOffAccountEntry>()
  let lastPrunedCommitted: (() => boolean) | null = null

  const pruneStale = (): void => {
    for (const [id, entry] of pending) {
      if (!entry.scheduled && !entry.committed()) {
        pending.delete(id)
      }
    }
  }

  const scheduleRetry = (sessionId: string, entry: PendingOffAccountEntry): void => {
    entry.scheduled = true
    entry.retrying = true
    void runEntry(sessionId, entry).catch((error: unknown) => {
      input.logger.warn('retrying off-account retirement failed', {
        scope: 'outgrown-child',
        sessionId,
        error
      })
    })
  }

  const runEntry = async (sessionId: string, entry: PendingOffAccountEntry): Promise<void> => {
    let outcome: OutgrownAccountSwitchOutcome = 'deferred'
    try {
      if (input.isDisposed()) {
        outcome = 'current'
        return
      }
      outcome = await retireStructuredAgentSessionChildOnOtherAccount(sessionId, {
        ...input,
        committed: entry.committed
      })
    } finally {
      if (pending.get(sessionId) === entry) {
        if (input.isDisposed() || outcome !== 'deferred' || !entry.committed()) {
          pending.delete(sessionId)
        } else {
          entry.scheduled = false
          entry.retrying = false
          if (entry.recheck) {
            entry.recheck = false
            scheduleRetry(sessionId, entry)
          }
        }
      }
    }
  }

  const attempt = (sessionId: string, committed: () => boolean): Promise<void> => {
    if (committed !== lastPrunedCommitted) {
      lastPrunedCommitted = committed
      pruneStale()
    }
    if (input.isDisposed()) {
      pending.delete(sessionId)
      return Promise.resolve()
    }
    const existing = pending.get(sessionId)
    if (existing && existing.committed === committed && existing.scheduled) {
      existing.recheck = true
      return Promise.resolve()
    }
    const entry: PendingOffAccountEntry = {
      committed,
      scheduled: true,
      retrying: false,
      recheck: false,
      transientRetries: 0
    }
    pending.set(sessionId, entry)
    return runEntry(sessionId, entry)
  }

  const retryIfPending = (sessionId: string): void => {
    const entry = input.isDisposed() ? undefined : pending.get(sessionId)
    if (!entry) {
      return
    }
    if (!entry.committed()) {
      if (!entry.scheduled) {
        pending.delete(sessionId)
      }
      return
    }
    entry.transientRetries = 0
    if (entry.scheduled) {
      entry.recheck = true
      return
    }
    scheduleRetry(sessionId, entry)
  }

  const noteCommitWhileRetrying = (sessionId: string): void => {
    const entry = input.isDisposed() ? undefined : pending.get(sessionId)
    if (
      entry &&
      entry.scheduled &&
      entry.retrying &&
      entry.transientRetries < MAX_TRANSIENT_COMMIT_RETRIES
    ) {
      entry.transientRetries += 1
      entry.recheck = true
    }
  }

  return {
    attempt,
    hasPending: (sessionId: string) => pending.has(sessionId),
    retryIfPending,
    noteCommitWhileRetrying,
    clear: (sessionId: string) => void pending.delete(sessionId),
    dispose: () => {
      pending.clear()
      lastPrunedCommitted = null
    }
  }
}
