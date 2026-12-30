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

type SessionHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
type SessionTabReader = Partial<Pick<SessionHost, 'deps'>> & {
  tabs: Pick<SessionHost['tabs'], 'getPersistedVisibleSessionTabIndex'> &
    Partial<Pick<SessionHost['tabs'], 'getSessionTabId' | 'isSessionTabVisible'>>
}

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
    const index = host.tabs.getPersistedVisibleSessionTabIndex?.()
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
      (host.tabs.getSessionTabId && host.tabs.isSessionTabVisible
        ? host.tabs.getSessionTabId(sessionId) !== null && host.tabs.isSessionTabVisible(sessionId)
        : (host.tabs.getPersistedVisibleSessionTabIndex?.().sessionIds.includes(sessionId) ??
          false)) || readTeammateListsChat(host, sessionId, workspaceId)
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
    db?.workerDispatches.getWorkerDispatch(row.owner_dispatch_id)?.state ??
    db?.remoteAttachments.getRemoteDispatchAttachment(row.owner_dispatch_id)?.state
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

/** Any pending/dispatched task on this worker incarnation keeps it working, including supervised stops in doubt and later tasks. Clear successors inherit root obligations; reclaimable workers may rest.
 *  `pastDecidedRests` skips a task whose worker rests and whose coordinator was told, or had no news to hear: mail starts its agent again. */
export function structuredWorkerOwesWork(
  db: OrchestrationDb | null,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>,
  pastDecidedRests = false
): boolean {
  const incarnation = db && ownedWorkerIncarnation(db, record)
  return (
    !!db &&
    !!incarnation &&
    db.db
      .prepare(
        `SELECT 1 FROM dispatch_contexts dispatch
          WHERE dispatch.process_incarnation = ? AND dispatch.status IN ('pending', 'dispatched')
            AND NOT (? AND EXISTS (
              SELECT 1 FROM worker_presence rest
                JOIN worker_dispatches worker ON worker.dispatch_id = rest.dispatch_id
               WHERE rest.dispatch_id = dispatch.id
                 AND worker.state = 'ready'
                 AND rest.presence IN ('resting', 'gone')
                 AND rest.report IS NULL
                 AND rest.reported_generation >= rest.generation
            ))
          LIMIT 1`
      )
      .get(incarnation, pastDecidedRests ? 1 : 0) !== undefined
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

type WorkerChats = { incarnations: Set<string>; written: Set<string> }

// Every chat's status asks, so the recorded workers are read once and then only as dispatches change.
const workerChatsByDb = new WeakMap<OrchestrationDb, WorkerChats>()

/** A write to this Dispatch may have named a worker; null means any of them. */
export function noteWorkerDispatchWritten(
  db: OrchestrationDb | null,
  dispatchId: string | null
): void {
  if (!db) {
    return
  }
  if (dispatchId === null) {
    workerChatsByDb.delete(db)
  } else {
    workerChatsByDb.get(db)?.written.add(dispatchId)
  }
}

/** Whether a chat belongs to a recorded orchestration worker (active, completed, or released). Every
 *  chat of a publication asks, so a host without the database looks for it once per publication,
 *  and one that has it open never looks. */
export function structuredWorkerChatLookup(
  openedDb: () => OrchestrationDb | null,
  openExistingDb: () => OrchestrationDb | null
): (record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>) => boolean {
  let absent = false
  return (record) => {
    const worker = workerIncarnationForRecord(record)
    if (!worker) {
      return false
    }
    const db = openedDb() ?? (absent ? null : openExistingDb())
    if (!db) {
      if (!absent) {
        absent = true
        setImmediate(() => {
          absent = false
        })
      }
      return false
    }
    const known = workerChatsByDb.get(db)
    const chats = known ?? { incarnations: new Set<string>(), written: new Set<string>() }
    if (!known || chats.written.size > 0) {
      const written = known ? JSON.stringify([...chats.written]) : null
      const among = (column: string): string =>
        written ? `AND ${column} IN (SELECT value FROM json_each(?))` : ''
      const rows = db.db
        .prepare(
          `SELECT process_incarnation AS incarnation, assignee_orca_session_id AS sessionId FROM dispatch_contexts
            WHERE assignee_orca_session_id IS NOT NULL ${among('id')}
          UNION SELECT process_incarnation, NULL FROM worker_terminal_resources
            WHERE process_incarnation IS NOT NULL ${among('owner_dispatch_id')}`
        )
        .all(...(written ? [written, written] : []))
      for (const { incarnation, sessionId } of rows) {
        if (typeof incarnation === 'string' && incarnation.length > 0) {
          chats.incarnations.add(incarnation)
        }
        if (typeof sessionId === 'string' && sessionId.length > 0) {
          chats.incarnations.add(structuredWorkerProcessIncarnation(sessionId))
        }
      }
      chats.written.clear()
      workerChatsByDb.set(db, chats)
    }
    return chats.incarnations.has(worker.incarnation)
  }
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
          listed = new Set(host?.tabs.getPersistedVisibleSessionTabIndex?.().sessionIds ?? [])
        } catch {
          listed = new Set()
        }
      }
      return listed.has(sessionId) || readTeammateListsChat(host, sessionId, workspaceId)
    }
  }
}
