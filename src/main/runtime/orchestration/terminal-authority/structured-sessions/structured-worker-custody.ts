/** Custody uses worker-terminal state rather than process liveness: mail can start an agent at rest.
 * Only released ends addressability; pending/unknown releases still route. Reclaimable workers owe no work and may rest. */

import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { RunningStructuredSession } from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerDispatchState } from '../../db/orchestration-records'
import {
  deriveWorkerTerminalListState,
  type WorkerTerminalResourceRow
} from '../release/worker-terminal-ownership'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  structuredWorkerHostScope,
  structuredWorkerProcessIncarnation,
  structuredWorkerRecordIsCurrent
} from './structured-worker-identity'

type SessionTabReader = Pick<
  NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  'getPersistedVisibleSessionTabIndex'
> &
  Partial<
    Pick<
      NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
      'getSessionTabId' | 'isSessionTabVisible' | 'deps'
    >
  >

type CustodySource =
  | ReturnType<typeof captureStructuredWorkerTabVisibility>
  | SessionTabReader
  | null

/** Judge ownership on the resolved successor session; absent host returns null because reading storage would install it. */
export function structuredWorkerOwned(
  running: RunningStructuredSession,
  source?: CustodySource
): boolean | null {
  if (source && 'installed' in source) {
    return source.installed
      ? structuredWorkerRecordIsCurrent(
          running.record,
          running.record.ownerObservation.claimStatus === 'released' &&
            source.isListed(running.sessionId, running.record.location.workspaceId)
        )
      : null
  }
  const host = source === undefined ? getStructuredAgentSessionHost() : source
  if (!host) {
    return null
  }
  return structuredWorkerRecordIsCurrent(
    running.record,
    running.record.ownerObservation.claimStatus === 'released' &&
      structuredSessionTabListed(host, running.sessionId, running.record.location.workspaceId)
  )
}

/** Whether the persisted tab index authoritatively omits the session; an unreadable index does not. */
export function structuredSessionTabRetired(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string
): boolean {
  try {
    if (typeof host.deps?.store?.isSessionTabRetired === 'function') {
      return host.deps.store.isSessionTabRetired(sessionId)
    }
    const index = host.getPersistedVisibleSessionTabIndex?.()
    return index?.present === true && !index.sessionIds.includes(sessionId)
  } catch {
    return false
  }
}

/** `structuredSessionTabRetired`, unless a teammate's own list in the chat's workspace still holds it. */
export function tabRetiredFromHostAndTeammateList(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string,
  location: { workspaceId: string }
): boolean {
  return (
    structuredSessionTabRetired(host, sessionId) &&
    !readTeammateListsChat(host, sessionId, location.workspaceId)
  )
}

/** A teammate's chat rests in their own workspace, which the host's tab index never records. */
function readTeammateListsChat(
  host: Pick<SessionTabReader, 'deps'> | null,
  sessionId: string,
  workspaceId: string
): boolean {
  try {
    return host?.deps?.teammateListsChat?.(sessionId, workspaceId) === true
  } catch {
    return false
  }
}

/** Whether the host's tab index or a teammate's own list in `workspaceId` still lists the chat;
 *  every path that ends a chat for good hides its tab. */
function structuredSessionTabListed(
  host: SessionTabReader,
  sessionId: string,
  workspaceId: string
): boolean {
  try {
    return (
      (host.getSessionTabId && host.isSessionTabVisible
        ? host.getSessionTabId(sessionId) !== null && host.isSessionTabVisible(sessionId)
        : (host.getPersistedVisibleSessionTabIndex?.().sessionIds.includes(sessionId) ?? false)) ||
      readTeammateListsChat(host, sessionId, workspaceId)
    )
  } catch {
    return false
  }
}

type CustodyRow = Pick<
  WorkerTerminalResourceRow,
  'owner_dispatch_id' | 'terminal_handle' | 'ownership_state' | 'release_state'
>

function ownerState(
  db: OrchestrationDb | null | undefined,
  row: CustodyRow
): WorkerDispatchState | undefined {
  return (
    db?.getWorkerDispatch?.(row.owner_dispatch_id)?.state ??
    db?.getRemoteDispatchAttachment?.(row.owner_dispatch_id)?.state
  )
}

/** Route while the user owns the chat and orchestration has not released it; unreadable ownership returns null. Release never closes the user's chat. */
export function structuredWorkerAddressable(
  db: OrchestrationDb | null | undefined,
  running: RunningStructuredSession,
  row: CustodyRow | undefined,
  source?: CustodySource
): boolean | null {
  const owned = structuredWorkerOwned(running, source)
  if (owned === null) {
    return null
  }
  // Release is read off the row alone, so an owner whose state is unreadable still answers.
  const custody = row
    ? deriveWorkerTerminalListState({
        workerState: ownerState(db, row) ?? 'unsupervised',
        agentTerminalHandle: row.terminal_handle,
        resource: row
      })
    : null
  return owned && custody !== 'released'
}

/** Any pending/dispatched task on this worker incarnation keeps it working, including supervised stops in doubt and later tasks. Clear successors inherit root obligations; reclaimable workers may rest. */
export function structuredWorkerOwesWork(
  db: OrchestrationDb | null,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): boolean {
  const incarnation = db && ownedWorkerIncarnation(db, record)
  return (
    !!db &&
    !!incarnation &&
    db.db
      .prepare(
        `SELECT 1 FROM dispatch_contexts
          WHERE process_incarnation = ? AND status IN ('pending', 'dispatched') LIMIT 1`
      )
      .get(incarnation) !== undefined
  )
}

/** Whether every open task on this worker rests in an accepted pause. Only its idle process may stop;
 *  the tasks stay owed, so deletion and provider switching still see them. */
export function structuredWorkerPaused(
  db: OrchestrationDb | null,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): boolean {
  const incarnation = db && ownedWorkerIncarnation(db, record)
  return (
    !!db &&
    !!incarnation &&
    db.db
      .prepare(
        `SELECT 1 FROM dispatch_contexts d
          WHERE d.process_incarnation = ? AND d.status IN ('pending', 'dispatched')
            AND NOT EXISTS (
              SELECT 1 FROM persistent_worker_pauses p
                JOIN worker_presence w ON w.dispatch_id = p.dispatch_id
               WHERE p.dispatch_id = d.id AND w.presence = 'resting'
                 AND w.generation = p.generation
            )
          LIMIT 1`
      )
      .get(incarnation) === undefined
  )
}

/** Whether this chat currently has an open (pending or dispatched) orchestration task assigned to it, owned or reused. */
export function structuredChatHasActiveDispatch(
  db: OrchestrationDb | null,
  sessionId: string
): boolean {
  if (!db || db.isClosed) {
    return false
  }
  const rootSessionId = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  try {
    return (
      db.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts
            WHERE assignee_orca_session_id = ? AND status IN ('pending', 'dispatched') LIMIT 1`
        )
        .get(rootSessionId) !== undefined
    )
  } catch {
    return false
  }
}

/** The first task this worker still owes, which names its chat. */
export function structuredWorkerOpenTaskTitle(
  db: OrchestrationDb | null,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): { title: string } | null {
  const incarnation = db && ownedWorkerIncarnation(db, record)
  if (!db || !incarnation) {
    return null
  }
  const row: unknown = db.db
    .prepare(
      `SELECT task.task_title, task.spec FROM dispatch_contexts dispatch
        JOIN tasks task ON task.id = dispatch.task_id
        WHERE dispatch.process_incarnation = ? AND dispatch.status IN ('pending', 'dispatched')
        ORDER BY dispatch.rowid LIMIT 1`
    )
    .get(incarnation)
  return typeof row === 'object' &&
    row !== null &&
    'task_title' in row &&
    (typeof row.task_title === 'string' || row.task_title === null) &&
    'spec' in row &&
    typeof row.spec === 'string'
    ? {
        title: buildOrchestrationTaskDisplayMetadata({
          taskTitle: row.task_title,
          spec: row.spec
        }).taskTitle
      }
    : null
}

/** Whether this chat belongs to a recorded orchestration worker (active, completed, or released). */
export function isStructuredWorkerChat(
  db: OrchestrationDb | null,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): boolean {
  const worker = workerIncarnationForRecord(record)
  if (!db || !worker) {
    return false
  }
  return (
    db.db
      .prepare(
        `SELECT 1 FROM worker_terminal_resources
          WHERE process_incarnation = ? AND host_scope IS ? LIMIT 1`
      )
      .get(worker.incarnation, worker.hostScope) !== undefined ||
    db.hasRecordedStructuredWorkerSession(worker.sessionId, worker.incarnation)
  )
}

function ownedWorkerIncarnation(
  db: OrchestrationDb,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): string | null {
  const worker = workerIncarnationForRecord(record)
  if (!worker) {
    return null
  }
  const owned = db.db
    .prepare(
      `SELECT 1 FROM worker_terminal_resources
        WHERE process_incarnation = ? AND host_scope IS ? AND ownership_state = 'owned' LIMIT 1`
    )
    .get(worker.incarnation, worker.hostScope)
  return owned === undefined ? null : worker.incarnation
}

function workerIncarnationForRecord(
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): { sessionId: string; hostScope: string; incarnation: string } | null {
  const hostScope = structuredWorkerHostScope(record.location)
  if (!hostScope) {
    return null
  }
  const sessionId = isOrcaSessionId(record.sessionId)
    ? canonicalOrcaSessionId(record.sessionId)
    : record.sessionId
  return {
    sessionId,
    hostScope: JSON.stringify(hostScope),
    incarnation: structuredWorkerProcessIncarnation(sessionId)
  }
}

/** Finite captured membership; unreadable visibility never proves an open released session. */
export function captureStructuredWorkerTabVisibility() {
  const host = getStructuredAgentSessionHost()
  let listed: ReadonlySet<string> | undefined
  return {
    installed: Boolean(host),
    isListed: (sessionId: string, workspaceId: string): boolean => {
      if (!listed) {
        try {
          listed = new Set(host?.getPersistedVisibleSessionTabIndex?.().sessionIds ?? [])
        } catch {
          listed = new Set()
        }
      }
      return listed.has(sessionId) || readTeammateListsChat(host, sessionId, workspaceId)
    }
  }
}
