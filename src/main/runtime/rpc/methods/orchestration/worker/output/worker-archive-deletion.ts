import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  RemoteDispatchAttachmentRow
} from '../../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { sessionIdFromStructuredWorkerIncarnation } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { chatAssigneeSessionId } from '../../../../../orchestration/workers/lifecycle/chat-assignee'
import { resolveStructuredWorkerForDispatch } from '../../structured-workers/orchestration-structured-worker-lifecycle'

function unverifiableDeletionError(dispatchId: string): OrchestrationError {
  return new OrchestrationError(
    'archive_unavailable',
    `Dispatch ${dispatchId} archive availability cannot be verified right now.`
  )
}

/** Fail-closed DeletedChats tombstone check for pre-collected candidate session IDs (zero SQLite on main). */
export async function assertArchiveSessionsNotDeleted(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  candidateSessionIds: readonly string[]
): Promise<void> {
  if (!getStructuredAgentSessionHost()) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  }
  const deletedChats = getStructuredAgentSessionHost()?.deps.store.deletedChats
  if (!deletedChats) {
    throw unverifiableDeletionError(dispatchId)
  }
  for (const sessionId of candidateSessionIds) {
    let deleted = false
    try {
      deleted = deletedChats.hasSession(sessionId)
    } catch {
      throw unverifiableDeletionError(dispatchId)
    }
    if (deleted) {
      throw new OrchestrationError(
        'archive_unavailable',
        `Dispatch ${dispatchId} cannot be shown because its chat is no longer recorded.`
      )
    }
  }
}

/** Enforces execution-host DeletedChats tombstones before any frozen worker archive is served. */
export async function assertWorkerArchiveNotDeleted(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  context: {
    dispatch?: DispatchContextRow | null
    attachment?: RemoteDispatchAttachmentRow | null
    resource?: Pick<WorkerTerminalResourceRow, 'terminal_handle'> | null
  } = {}
): Promise<void> {
  const candidates = new Set<string>()
  const add = (sessionId: string | null | undefined): void => {
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      candidates.add(sessionId)
    }
  }
  const dispatch = context.dispatch ?? db.dispatches.getDispatchContextById(dispatchId)
  if (dispatch) {
    add(dispatch.assignee_orca_session_id)
    add(chatAssigneeSessionId(dispatch.assignee_handle ?? null))
    add(sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation))
    add(resolveStructuredWorkerForDispatch(db, dispatchId)?.sessionId)
  }
  if (context.attachment) {
    add(chatAssigneeSessionId(context.attachment.terminal_handle))
    add(sessionIdFromStructuredWorkerIncarnation(context.attachment.process_incarnation))
  }
  if (context.resource) {
    add(chatAssigneeSessionId(context.resource.terminal_handle))
  }
  await assertArchiveSessionsNotDeleted(runtime, dispatchId, [...candidates])
}
