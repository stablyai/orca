import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../runtime/orchestration/db/orchestration-records'
import {
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'

export type WorkerLineageResolution =
  | { status: 'not_worker' }
  | { status: 'resolved'; creatorSessionId: string }
  | { status: 'unresolved'; reason: string; cause?: unknown }

export type WorkerBotLineageLookup = {
  /** Resolves worker/follow-up/retry dispatch lineage back to the originating session ID. */
  resolveWorkerLineage: (sessionId: string) => WorkerLineageResolution
  /** Reads the workspaceId for a given session ID from the session record store. */
  getSessionWorkspaceId: (sessionId: string) => string | null
}

function readStringField(row: unknown, key: string): string | null {
  if (typeof row !== 'object' || row === null || !(key in row)) {
    return null
  }
  const value = Object.getOwnPropertyDescriptor(row, key)?.value
  return typeof value === 'string' && value.length > 0 ? value : null
}

function sessionLineageCandidates(sessionId: string): string[] {
  const candidates = new Set<string>()
  if (isOrcaSessionId(sessionId)) {
    try {
      candidates.add(canonicalOrcaSessionId(sessionId))
    } catch {
      // Minimal test hosts may omit clear-lineage store indexes; keep checking the exact session ID.
    }
  }
  candidates.add(sessionId)
  return [...candidates]
}

/** Walks OrchestrationDb dispatches by assignee session ID only (never by shared worktree) to find the root creator session. */
export function createOrchestrationWorkerLineageLookup(deps: {
  getOrchestrationDb: () => OrchestrationDb | null
  getSessionWorkspaceId: (sessionId: string) => string | null
  /** Optional signal that no orchestration DB file exists on disk yet (so no worker dispatches exist). */
  hasOrchestrationDbFile?: () => boolean
}): WorkerBotLineageLookup {
  return {
    resolveWorkerLineage: (sessionId) => {
      let db: OrchestrationDb | null
      try {
        db = deps.getOrchestrationDb()
      } catch (cause) {
        return {
          status: 'unresolved',
          reason: 'Failed to open orchestration database while verifying worker Bot lineage.',
          cause
        }
      }
      if (!db) {
        if (deps.hasOrchestrationDbFile?.() === false) {
          return { status: 'not_worker' }
        }
        return {
          status: 'unresolved',
          reason: 'Orchestration database is unavailable to verify worker Bot lineage.'
        }
      }
      try {
        let initialDispatch: DispatchContextRow | null = null
        for (const candidateId of sessionLineageCandidates(sessionId)) {
          initialDispatch = findLatestDispatchForSession(db, candidateId)
          if (initialDispatch) {
            break
          }
        }
        if (!initialDispatch) {
          return { status: 'not_worker' }
        }
        return walkDispatchToRootCreatorSession(db, initialDispatch, sessionId)
      } catch (cause) {
        return {
          status: 'unresolved',
          reason: `Failed to query worker lineage for session "${sessionId}".`,
          cause
        }
      }
    },
    getSessionWorkspaceId: deps.getSessionWorkspaceId
  }
}

export function findLatestDispatchForSession(
  db: OrchestrationDb,
  sessionId: string
): DispatchContextRow | null {
  const bySession: unknown = db.db
    .prepare(
      `SELECT id
       FROM dispatch_contexts
       WHERE assignee_orca_session_id = ?
       ORDER BY rowid DESC
       LIMIT 1`
    )
    .get(sessionId)
  const sessionDispatchId = readStringField(bySession, 'id')
  if (!sessionDispatchId) {
    return null
  }
  const row = db.getDispatchContextById(sessionDispatchId)
  if (!row) {
    throw new Error(`Dispatch "${sessionDispatchId}" disappeared while resolving worker lineage.`)
  }
  return row
}

function walkDispatchToRootCreatorSession(
  db: OrchestrationDb,
  start: DispatchContextRow,
  sessionId: string
): WorkerLineageResolution {
  const visited = new Set<string>()
  let current: DispatchContextRow = start

  while (true) {
    visited.add(current.id)
    const parentId =
      current.creator_dispatch_id ??
      current.follow_up_of_dispatch_id ??
      current.retry_of_dispatch_id
    if (!parentId) {
      break
    }
    if (visited.has(parentId)) {
      return {
        status: 'unresolved',
        reason: `Cycle detected at dispatch "${parentId}" while resolving worker lineage for session "${sessionId}".`
      }
    }
    const parent = db.getDispatchContextById(parentId)
    if (!parent) {
      return {
        status: 'unresolved',
        reason: `Parent dispatch "${parentId}" not found while resolving worker lineage for session "${sessionId}".`
      }
    }
    current = parent
  }

  const rootCreatorSession = current.creator_orca_session_id?.trim() || null
  if (!rootCreatorSession) {
    return {
      status: 'unresolved',
      reason: `Root dispatch "${current.id}" has no creator session ID for worker "${sessionId}".`
    }
  }
  return { status: 'resolved', creatorSessionId: rootCreatorSession }
}

/** Identifies live or persisted orchestration Worker sessions so byHome never injects Provider Bot credentials into them. */
export function isWorkerSessionForProviderBinding(
  sessionId: string,
  executionHostId: string,
  getOrchestrationDb?: () => OrchestrationDb | null
): boolean {
  const candidateIds = sessionLineageCandidates(sessionId)
  for (const id of candidateIds) {
    if (structuredWorkerIdentities.getBySessionId(id) !== null) {
      return true
    }
  }
  if (!getOrchestrationDb) {
    return false
  }
  let db: OrchestrationDb | null
  try {
    db = getOrchestrationDb()
  } catch (cause) {
    throw new BotProviderError(
      'missing_provider_config',
      `Failed to open orchestration database while verifying whether session "${sessionId}" is a Worker; refusing to inject Bot provider credentials.`,
      { executionHostId, cause }
    )
  }
  if (!db) {
    return false
  }
  try {
    for (const id of candidateIds) {
      const incarnation = structuredWorkerProcessIncarnation(id)
      if (
        findLatestDispatchForSession(db, id) !== null ||
        db.hasRecordedStructuredWorkerSession(id, incarnation) ||
        db.getWorkerTerminalResourceByProcessIncarnation?.(incarnation) !== undefined
      ) {
        return true
      }
    }
  } catch (cause) {
    throw new BotProviderError(
      'missing_provider_config',
      `Failed to verify Worker session identity for "${sessionId}" in orchestration database; refusing to inject Bot provider credentials.`,
      { executionHostId, cause }
    )
  }
  return false
}
