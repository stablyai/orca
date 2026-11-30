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
      'getSessionTabId' | 'isSessionTabVisible'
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
            source.isListed(running.sessionId)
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
      structuredSessionTabListed(host, running.sessionId)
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

/** Retirement is the tab index: every path that ends a chat for good hides its tab. */
function structuredSessionTabListed(host: SessionTabReader, sessionId: string): boolean {
  try {
    return host.getSessionTabId && host.isSessionTabVisible
      ? host.getSessionTabId(sessionId) !== null && host.isSessionTabVisible(sessionId)
      : (host.getPersistedVisibleSessionTabIndex?.().sessionIds.includes(sessionId) ?? false)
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
/** Seeks `idx_dispatch_contexts_open_incarnation`, so a settled worker's recheck doesn't walk every open dispatch. */
export const OPEN_DISPATCH_FOR_WORKER_SQL = `SELECT 1 FROM dispatch_contexts
  WHERE process_incarnation = ? AND status IN ('pending', 'dispatched') LIMIT 1`

export function structuredWorkerOwesWork(
  db: OrchestrationDb | null,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>
): boolean {
  const incarnation = db && ownedWorkerIncarnation(db, record)
  return (
    !!db &&
    !!incarnation &&
    db.db.prepare(OPEN_DISPATCH_FOR_WORKER_SQL).get(incarnation) !== undefined
  )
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

function ownedWorkerIncarnation(
  db: OrchestrationDb,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>,
  incarnation = workerIncarnation(record)
): string | null {
  const hostScope = structuredWorkerHostScope(record.location)
  if (!hostScope) {
    return null
  }
  const owned = db.db
    .prepare(
      `SELECT 1 FROM worker_terminal_resources
        WHERE process_incarnation = ? AND host_scope IS ? AND ownership_state = 'owned' LIMIT 1`
    )
    .get(incarnation, JSON.stringify(hostScope))
  return owned === undefined ? null : incarnation
}

function workerIncarnation(record: Pick<AgentSessionConversationView, 'sessionId'>): string {
  return structuredWorkerProcessIncarnation(
    isOrcaSessionId(record.sessionId) ? canonicalOrcaSessionId(record.sessionId) : record.sessionId
  )
}

/** `structuredWorkerOwesWork` for a pass over many chats: one read of every open dispatch, then an ownership
 *  read only for chats one names. */
export function structuredWorkersOwingWork(
  db: OrchestrationDb | null
): (record: Pick<AgentSessionConversationView, 'sessionId' | 'location'>) => boolean {
  if (!db) {
    return () => false
  }
  const open = new Set(
    db.db
      .prepare(
        `SELECT DISTINCT process_incarnation FROM dispatch_contexts
          WHERE status IN ('pending', 'dispatched') AND process_incarnation IS NOT NULL`
      )
      .all()
      .flatMap(({ process_incarnation }) =>
        typeof process_incarnation === 'string' ? [process_incarnation] : []
      )
  )
  return (record) => {
    const incarnation = workerIncarnation(record)
    return open.has(incarnation) && ownedWorkerIncarnation(db, record, incarnation) !== null
  }
}

/** Finite captured membership; unreadable visibility never proves an open released session. */
export function captureStructuredWorkerTabVisibility() {
  const host = getStructuredAgentSessionHost()
  let listed: ReadonlySet<string> | undefined
  return {
    installed: Boolean(host),
    isListed: (sessionId: string): boolean => {
      if (!listed) {
        try {
          listed = new Set(host?.getPersistedVisibleSessionTabIndex?.().sessionIds ?? [])
        } catch {
          listed = new Set()
        }
      }
      return listed.has(sessionId)
    }
  }
}
