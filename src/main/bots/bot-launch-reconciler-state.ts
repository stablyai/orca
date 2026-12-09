// Strictly monotonic per-revision reconciliation tracker and pure guards for bot launch propagation.
import type { Bot } from '../../shared/bot-types'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import { isAgentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'

type PendingBotReconciliation = {
  revision: number
  /** True while workspace enumeration for this revision has not completed cleanly. */
  workspaceUnenumerated: boolean
  /** Individual sessions that could not be reconciled during this revision's enumeration. */
  pendingSessions: Set<string>
  /** Sessions already reconciled at this revision (avoids re-checking while workspaceUnenumerated). */
  reconciledSessions: Set<string>
}

export type BotLaunchReconciler = {
  markPendingWorkspace: (botId: string, revision: number) => void
  /** Records the enumerated session IDs for `revision` and returns only those not yet reconciled. */
  markEnumerated: (botId: string, revision: number, sessionIds: readonly string[]) => string[]
  markPendingSession: (botId: string, revision: number, sessionId: string) => void
  hasPending: (botId: string) => boolean
  hasPendingSession: (botId: string, sessionId: string) => boolean
  clearSession: (botId: string, revision: number, sessionId: string) => void
  /** Retires an in-flight revision superseded by a newer revision, cleared launch, or agent change. */
  abandonRevision: (botId: string, revision: number) => void
  /** Reclaims all pending and completion tracking when a bot is deleted. */
  forgetBot: (botId: string) => void
  /** Distinct bot IDs currently retained in pending or completion maps (for lifecycle verification). */
  trackedBotCount: () => number
  reset: () => void
}

/** Tracks bot launch revisions whose propagation is in flight or did not finish cleanly.
 *  Strictly monotonic by revision so late failures from older revisions never resurrect pending state. */
export function createBotLaunchReconciler(): BotLaunchReconciler {
  const pending = new Map<string, PendingBotReconciliation>()
  const completedRevisions = new Map<string, number>()

  const isStaleRevision = (botId: string, revision: number): boolean =>
    revision <= (completedRevisions.get(botId) ?? -1)

  const entryFor = (botId: string, revision: number): PendingBotReconciliation | null => {
    if (isStaleRevision(botId, revision)) {
      return null
    }
    const existing = pending.get(botId)
    if (existing && existing.revision > revision) {
      return null
    }
    if (existing && existing.revision === revision) {
      return existing
    }
    const created: PendingBotReconciliation = {
      revision,
      workspaceUnenumerated: false,
      pendingSessions: new Set(),
      reconciledSessions: new Set()
    }
    pending.set(botId, created)
    return created
  }

  return {
    markPendingWorkspace: (botId, revision) => {
      const entry = entryFor(botId, revision)
      if (!entry) {
        return
      }
      entry.workspaceUnenumerated = true
    },
    markEnumerated: (botId, revision, sessionIds) => {
      const entry = pending.get(botId)
      if (!entry || entry.revision !== revision) {
        return []
      }
      for (const sessionId of sessionIds) {
        if (!entry.reconciledSessions.has(sessionId)) {
          entry.pendingSessions.add(sessionId)
        }
      }
      entry.workspaceUnenumerated = false
      if (entry.pendingSessions.size === 0) {
        pending.delete(botId)
        completedRevisions.set(botId, Math.max(completedRevisions.get(botId) ?? -1, revision))
      }
      return [...entry.pendingSessions]
    },
    markPendingSession: (botId, revision, sessionId) => {
      const entry = entryFor(botId, revision)
      if (!entry) {
        return
      }
      if (!entry.reconciledSessions.has(sessionId)) {
        entry.pendingSessions.add(sessionId)
      }
    },
    hasPending: (botId) => {
      const entry = pending.get(botId)
      return entry !== undefined && (entry.workspaceUnenumerated || entry.pendingSessions.size > 0)
    },
    hasPendingSession: (botId, sessionId) => {
      const entry = pending.get(botId)
      if (!entry) {
        return false
      }
      if (entry.pendingSessions.has(sessionId)) {
        return true
      }
      return entry.workspaceUnenumerated && !entry.reconciledSessions.has(sessionId)
    },
    clearSession: (botId, revision, sessionId) => {
      const entry = pending.get(botId)
      if (!entry || revision !== entry.revision) {
        return
      }
      entry.pendingSessions.delete(sessionId)
      entry.reconciledSessions.add(sessionId)
      if (!entry.workspaceUnenumerated && entry.pendingSessions.size === 0) {
        pending.delete(botId)
        completedRevisions.set(botId, Math.max(completedRevisions.get(botId) ?? -1, revision))
      }
    },
    abandonRevision: (botId, revision) => {
      completedRevisions.set(botId, Math.max(completedRevisions.get(botId) ?? -1, revision))
      const entry = pending.get(botId)
      if (entry && entry.revision === revision) {
        pending.delete(botId)
      }
    },
    forgetBot: (botId) => {
      pending.delete(botId)
      completedRevisions.delete(botId)
    },
    trackedBotCount: () => {
      const ids = new Set<string>(pending.keys())
      for (const id of completedRevisions.keys()) {
        ids.add(id)
      }
      return ids.size
    },
    reset: () => {
      pending.clear()
      completedRevisions.clear()
    }
  }
}

export const sharedBotLaunchReconciler = createBotLaunchReconciler()

export class BotLaunchStaleWriteError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'BotLaunchStaleWriteError'
  }
}

export function botHomeExecutionLocation(
  bot: Pick<Bot, 'folderWorkspaceId' | 'hostId'>
): AgentSessionExecutionLocation {
  return {
    workspaceKind: 'folder',
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    executionHostId: bot.hostId,
    wslDistro: null
  }
}

export function isRecordWritableForOptions(record: AgentSessionRecord): boolean {
  const { lease } = record
  return (
    lease.claimStatus === 'live' ||
    (lease.claimStatus === 'released' && lease.ownerProcess === null)
  )
}

export function isLeaseMovedError(error: unknown): boolean {
  return (
    isAgentSessionRefusalError(error) &&
    error.refusal.code === 'agent_session_ownership_unknown' &&
    error.refusal.details?.reason === 'leaseMoved'
  )
}

export function isBotLaunchSupersededError(error: unknown): boolean {
  if (error instanceof BotLaunchStaleWriteError) {
    return true
  }
  if (
    !isAgentSessionRefusalError(error) ||
    error.refusal.code !== 'agent_session_ownership_unknown'
  ) {
    return false
  }
  return error.refusal.details?.reason === 'replaySuperseded'
}

export function cleanupSupersededRevision(
  reconciler: BotLaunchReconciler,
  getBot: (botId: string) => Bot | undefined,
  botId: string,
  revision: number
): void {
  if (!getBot(botId)) {
    reconciler.forgetBot(botId)
  } else {
    reconciler.abandonRevision(botId, revision)
  }
}
