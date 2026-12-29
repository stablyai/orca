import type Database from '../../../../sqlite/sync-database'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  STRUCTURED_WORKER_HANDLE_PREFIX,
  isStructuredWorkerHandle
} from '#shared/orchestration/workers/structured-worker-handle'
import {
  STRUCTURED_WORKER_INCARNATION_PREFIX,
  sessionIdFromStructuredWorkerIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { currentRunCoordinatorOrcaSessionIdSql } from '../runs/run-coordinator-orca-session'

const CURRENT_COORDINATOR_ORCA_SESSION_ID_SQL = currentRunCoordinatorOrcaSessionIdSql('runs')

// GLOB narrows by case-sensitive prefix; canonical identity predicates still decide.
const HANDLE_GLOB = `${STRUCTURED_WORKER_HANDLE_PREFIX}*`
const INCARNATION_GLOB = `${STRUCTURED_WORKER_INCARNATION_PREFIX}*`

// Filter incarnations in JS. A second GLOB can make SQLite walk the incarnation index for every worker.
const RECORDED_WORKER_SESSIONS_SQL = `
  WITH pending(handle) AS (SELECT value FROM json_each(?))
  SELECT assignee_handle AS handle, process_incarnation AS incarnation FROM dispatch_contexts
  WHERE assignee_handle IN (SELECT handle FROM pending) AND process_incarnation IS NOT NULL
  UNION
  SELECT terminal_handle, process_incarnation FROM worker_terminal_resources
  WHERE terminal_handle IN (SELECT handle FROM pending) AND process_incarnation IS NOT NULL`

// Partial indexes hold exactly the rows still to backfill, so each open reads those, not every Dispatch.
const ASSIGNEE_PENDING_SQL = `assignee_orca_session_id IS NULL
  AND (process_incarnation GLOB '${INCARNATION_GLOB}' OR assignee_handle GLOB '${HANDLE_GLOB}')`
const CREATOR_PENDING_SQL = `creator_orca_session_id IS NULL AND creator_handle GLOB '${HANDLE_GLOB}'`

/** Backfill only unambiguous local non-WSL structured incarnation evidence, never pane identity or a current recorded id.
 * Repeat on every open because rollback writers can omit these columns after the v42 stamp; SQLite keeps
 * the partial indexes current for every writer, old builds included. */
export function backfillStructuredWorkerOrcaSessionIds(db: Database.Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dispatch_assignee_orca_session_backfill
      ON dispatch_contexts(id) WHERE ${ASSIGNEE_PENDING_SQL};
    CREATE INDEX IF NOT EXISTS idx_dispatch_creator_orca_session_backfill
      ON dispatch_contexts(id) WHERE ${CREATOR_PENDING_SQL};
  `)
  // Read all pending handles for one lookup. Match each identity again on write in case it changed.
  const assignees = db
    .prepare(
      `SELECT id, assignee_handle, process_incarnation
       FROM dispatch_contexts INDEXED BY idx_dispatch_assignee_orca_session_backfill
       WHERE ${ASSIGNEE_PENDING_SQL}`
    )
    .all()
  const creators = db
    .prepare(
      `SELECT id, creator_handle
       FROM dispatch_contexts INDEXED BY idx_dispatch_creator_orca_session_backfill
       WHERE ${CREATOR_PENDING_SQL}`
    )
    .all()
  // An old-generation coordinator id is stale; backfill from the handle's proven session.
  const coordinators = db
    .prepare(
      `SELECT id, coordinator_handle, consumer_generation FROM runs
       WHERE ${CURRENT_COORDINATOR_ORCA_SESSION_ID_SQL} IS NULL AND coordinator_handle GLOB ?`
    )
    .all(HANDLE_GLOB)

  let recordedSessions: Map<string, Set<string>> | undefined
  const orcaSessionIdFor = (handle: unknown, incarnation: unknown): string | null => {
    if (incarnation != null && typeof incarnation !== 'string') {
      return null
    }
    const sessions = new Set<string>()
    if (incarnation != null) {
      const sessionId = sessionIdFromStructuredWorkerIncarnation(incarnation)
      if (!sessionId) {
        // A live non-structured incarnation says this row is some other process.
        return null
      }
      sessions.add(sessionId)
    }
    if (typeof handle === 'string' && isStructuredWorkerHandle(handle)) {
      recordedSessions ??= recordedWorkerSessionsByHandle(db, [
        ...assignees.map((row) => row.assignee_handle),
        ...creators.map((row) => row.creator_handle),
        ...coordinators.map((row) => row.coordinator_handle)
      ])
      for (const sessionId of recordedSessions.get(handle) ?? []) {
        sessions.add(sessionId)
      }
    }
    const [sessionId, ...others] = sessions
    return sessionId && others.length === 0 && isOrcaSessionId(sessionId) ? sessionId : null
  }

  const setAssignee = db.prepare(
    `UPDATE dispatch_contexts SET assignee_orca_session_id = ?
     WHERE id = ? AND assignee_orca_session_id IS NULL
       AND assignee_handle IS ? AND process_incarnation IS ?`
  )
  for (const row of assignees) {
    const orcaSessionId = orcaSessionIdFor(row.assignee_handle, row.process_incarnation)
    if (orcaSessionId && typeof row.id === 'string') {
      setAssignee.run(orcaSessionId, row.id, row.assignee_handle, row.process_incarnation)
    }
  }

  const setCreator = db.prepare(
    `UPDATE dispatch_contexts SET creator_orca_session_id = ?
     WHERE id = ? AND creator_orca_session_id IS NULL AND creator_handle = ?`
  )
  for (const row of creators) {
    const orcaSessionId = orcaSessionIdFor(row.creator_handle, null)
    if (orcaSessionId && typeof row.id === 'string') {
      setCreator.run(orcaSessionId, row.id, row.creator_handle)
    }
  }

  const setCoordinator = db.prepare(
    `UPDATE runs SET coordinator_orca_session_id = ?,
       coordinator_orca_session_id_generation = consumer_generation
     WHERE id = ? AND ${CURRENT_COORDINATOR_ORCA_SESSION_ID_SQL} IS NULL
       AND coordinator_handle = ? AND consumer_generation = ?`
  )
  for (const row of coordinators) {
    const orcaSessionId = orcaSessionIdFor(row.coordinator_handle, null)
    if (orcaSessionId && typeof row.id === 'string') {
      setCoordinator.run(orcaSessionId, row.id, row.coordinator_handle, row.consumer_generation)
    }
  }
}

function recordedWorkerSessionsByHandle(
  db: Database.Database,
  pending: readonly unknown[]
): Map<string, Set<string>> {
  const handles = new Set(
    pending.filter((value) => typeof value === 'string' && isStructuredWorkerHandle(value))
  )
  const sessionsByHandle = new Map<string, Set<string>>()
  const rows = db.prepare(RECORDED_WORKER_SESSIONS_SQL).all(JSON.stringify([...handles]))
  for (const row of rows) {
    const sessionId =
      typeof row.incarnation === 'string'
        ? sessionIdFromStructuredWorkerIncarnation(row.incarnation)
        : null
    if (typeof row.handle !== 'string' || !sessionId) {
      continue
    }
    const sessions = sessionsByHandle.get(row.handle) ?? new Set<string>()
    sessions.add(sessionId)
    sessionsByHandle.set(row.handle, sessions)
  }
  return sessionsByHandle
}
