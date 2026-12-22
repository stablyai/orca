import { sleepingAgentLaunchConfigSchema } from '../../../../../shared/workspace-session/workspace-session-sleeping-agents'
import { resolveWorkerLineageFacts, FOLLOW_UP_MESSAGE_TYPES } from './worker-follow-up-plan'

import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ExactWorkerProviderSession } from '../../../../../shared/orchestration/workers/orchestration-worker-output'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { agentProviderSessionsEqual } from '../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { isLocalHookConnectionId } from '../../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { DispatchContextRow } from '../orchestration-records'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../orchestration-db'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  WORKER_TERMINAL_RESOURCE_COLUMN_LIST
} from '../row-column-lists'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { OrchestrationError } from '../../orchestration-error'

/** The conversation a closed terminal worker reopens in, as the resume path takes it. */
export type WorkerResumeSession = {
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata
  captureHostId: ExecutionHostId
  /** The recipe the worker launched with; its pane's own record is gone once it closes (#37693). */
  launchConfig?: SleepingAgentLaunchConfig
  /** The terminal's tab name when last seen, so a named worker reopens under it; null once reset. */
  title?: string | null
}

export function getFollowUpDispatch(
  db: Pick<OrchestrationDb, 'db'>,
  dispatchId: string
): DispatchContextRow | undefined {
  // Explicit projection so SyncDatabase caches this per-lineage-step statement; `SELECT *` never is.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
  return db.db
    .prepare(
      `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts WHERE follow_up_of_dispatch_id = ?`
    )
    .get(dispatchId) as DispatchContextRow | undefined
}

export function assertWorkerFollowUpUnclaimed(
  db: Pick<OrchestrationDb, 'db'>,
  dispatchId: string
): void {
  const claimed = getFollowUpDispatch(db, dispatchId)
  if (claimed) {
    throw new OrchestrationError(
      'follow_up_claimed',
      `Dispatch ${dispatchId} already continues as Dispatch ${claimed.id}.`,
      { followUpDispatchId: claimed.id }
    )
  }
}

/** Whether a report's task id names a Task from earlier in its Dispatch's follow-up chain, which a
 *  worker that ran them all may still quote. Its own Task, or any other, is not. */
export function isEarlierTaskOfDispatch(
  db: { getDispatchContextById(dispatchId: string): DispatchContextRow | undefined },
  dispatch: Pick<DispatchContextRow, 'id' | 'task_id' | 'follow_up_of_dispatch_id'>,
  taskId: string
): boolean {
  const seen = new Set([dispatch.id])
  for (
    let earlier = dispatch.follow_up_of_dispatch_id
      ? db.getDispatchContextById(dispatch.follow_up_of_dispatch_id)
      : undefined;
    earlier && !seen.has(earlier.id);
    earlier = earlier.follow_up_of_dispatch_id
      ? db.getDispatchContextById(earlier.follow_up_of_dispatch_id)
      : undefined
  ) {
    if (earlier.task_id === taskId) {
      return taskId !== dispatch.task_id
    }
    seen.add(earlier.id)
  }
  return false
}

export type WorkerLineage = {
  latest: DispatchContextRow
  resource: WorkerTerminalResourceRow | undefined
}

/** The reads a lineage walk needs; the database itself, or a reader that memoizes them. */
export type WorkerLineageReader = Pick<OrchestrationDb, 'db'> & {
  getDispatchContextById(dispatchId: string): DispatchContextRow | undefined
  getWorkerTerminalResourceByOwner(dispatchId: string): WorkerTerminalResourceRow | undefined
  getWorkerTerminalResourceFormerlyOwnedBy(
    dispatchId: string
  ): WorkerTerminalResourceRow | undefined
}

/** A worker's newest Dispatch and resource, from any Dispatch it ran; follow-ups and `worker-start --terminal` both continue it. */
export function resolveWorkerLineage(
  db: WorkerLineageReader,
  dispatchId: string,
  followUp: (id: string) => DispatchContextRow | undefined = (id) => getFollowUpDispatch(db, id),
  cache?: Map<string, WorkerLineage>
): WorkerLineage | undefined {
  return resolveWorkerLineageFacts(
    {
      dispatch: (id) => db.getDispatchContextById(id),
      ownedResource: (id) => db.getWorkerTerminalResourceByOwner(id),
      formerResource: (id) => db.getWorkerTerminalResourceFormerlyOwnedBy(id),
      followUp
    },
    dispatchId,
    cache
  )
}

export function readWorkerResumeSession(
  resource: Pick<WorkerTerminalResourceRow, 'resume_session'> | undefined
): WorkerResumeSession | null {
  if (!resource?.resume_session) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(resource.resume_session)
    if (typeof parsed !== 'object' || parsed === null) {
      return null
    }
    const agent = 'agent' in parsed ? parsed.agent : undefined
    const connectionId = 'connectionId' in parsed ? parsed.connectionId : undefined
    const providerSession = normalizeAgentProviderSession(
      'providerSession' in parsed ? parsed.providerSession : undefined
    )
    const launchConfig = sleepingAgentLaunchConfigSchema.parse(
      'launchConfig' in parsed ? parsed.launchConfig : undefined
    )
    const title = 'title' in parsed ? parsed.title : undefined
    return isTuiAgent(agent) &&
      providerSession &&
      (connectionId === null || typeof connectionId === 'string')
      ? {
          agent,
          providerSession,
          captureHostId: getConnectionExecutionHostId(connectionId),
          ...(launchConfig ? { launchConfig } : {}),
          ...(title === null || (typeof title === 'string' && title) ? { title } : {})
        }
      : null
  } catch {
    return null
  }
}

/** Keep the agent's conversation on its worker's row while hook rows still name it; they vanish with the pane. */
export function recordWorkerResumeSession(
  db: OrchestrationDb,
  resourceId: string,
  session: ExactWorkerProviderSession | null,
  userTitle?: string | null
): void {
  if (!session || !isTuiAgent(session.agent)) {
    return
  }
  // WSL relay tags are local transport; only SSH connection IDs identify remote hosts.
  const connectionId = isLocalHookConnectionId(session.connectionId)
    ? null
    : (session.connectionId ?? null)
  const launchConfig =
    session.launchConfig ?? recordedLaunchConfigOf(db, resourceId, session, connectionId)
  // Undefined: the tab is gone and no name can be read, so the stored one stands.
  const title =
    userTitle === undefined
      ? readWorkerResumeSession(db.getWorkerTerminalResource(resourceId))?.title
      : userTitle
  const value = JSON.stringify({
    agent: session.agent,
    providerSession: session.providerSession,
    connectionId,
    ...(launchConfig ? { launchConfig } : {}),
    ...(title !== undefined ? { title } : {})
  })
  // A repeat of the stored conversation writes nothing.
  db.db
    .prepare(
      'UPDATE worker_terminal_resources SET resume_session = ? WHERE id = ? AND resume_session IS NOT ?'
    )
    .run(value, resourceId, value)
}

/** A tab rename or reset, saved as it happens: a user can close the tab before any capture. */
export function recordWorkerResumeTitle(
  db: OrchestrationDb,
  tabId: string,
  title: string | null
): void {
  const panePrefix = `${tabId}:`
  db.db
    .prepare(
      `UPDATE worker_terminal_resources SET resume_session = json_set(resume_session, '$.title', ?)
        WHERE resume_session IS NOT NULL AND ownership_state != 'released'
          AND substr(pane_key, 1, ?) = ?`
    )
    .run(title, panePrefix.length, panePrefix)
}

/** The recipe this row already holds for the same conversation: a capture after the agent exited no
 *  longer reads its launch, but the conversation it reports is still the one that launch started. */
function recordedLaunchConfigOf(
  db: OrchestrationDb,
  resourceId: string,
  session: ExactWorkerProviderSession,
  connectionId: string | null
): SleepingAgentLaunchConfig | undefined {
  const stored = readWorkerResumeSession(db.getWorkerTerminalResource(resourceId))
  return stored &&
    stored.agent === session.agent &&
    stored.captureHostId === getConnectionExecutionHostId(connectionId) &&
    agentProviderSessionsEqual(session.agent, stored.providerSession, session.providerSession)
    ? stored.launchConfig
    : undefined
}

/** A reopened worker keeps its conversation until its own pane reports one. */
export function carryWorkerResumeSession(
  db: OrchestrationDb,
  toDispatchId: string,
  from: Pick<WorkerTerminalResourceRow, 'resume_session'>
): void {
  db.db
    .prepare(
      `UPDATE worker_terminal_resources SET resume_session = COALESCE(resume_session, ?)
        WHERE owner_dispatch_id = ?`
    )
    .run(from.resume_session, toDispatchId)
}

/** Mail a coordinator sends a working worker, and so what continues one once it has reported. */

const UNREAD_FOLLOW_UP_MAIL_SQL = `SELECT 1 FROM messages
  WHERE to_handle = 'dispatch:' || dispatch_contexts.id AND read = 0
    AND delivery_contract = 'current_delivery'
    AND type IN (${FOLLOW_UP_MESSAGE_TYPES.map((type) => `'${type}'`).join(', ')})`

/** In the report's own settlement, so a restart cannot lose mail the worker never read. */
export function markUnreadFollowUpMail(db: OrchestrationDb, dispatchId: string): void {
  db.db
    .prepare(
      `UPDATE dispatch_contexts SET follow_up_mail_at = datetime('now')
        WHERE id = ? AND EXISTS (${UNREAD_FOLLOW_UP_MAIL_SQL})`
    )
    .run(dispatchId)
}

/** In the follow-up's claim, so its first `check` finds the mail. A terminal's start prompt is that mail's
 *  wake; a pointer whose Enter is in flight keeps its stamps to settle. A chat is handed each message whole
 *  after its Task, so the mail stays undelivered for that. */
export function takeFollowUpMail(
  db: OrchestrationDb,
  fromDispatchId: string,
  toDispatchId: string
): void {
  const chat = receivesMailWhole(db.getDispatchContextById(fromDispatchId)?.assignee_handle)
  db.db
    .prepare(
      `UPDATE messages
          SET to_handle = ?,
              delivered_at = CASE WHEN ? THEN NULL
                WHEN pointer_enter_pending = 0 THEN datetime('now') ELSE delivered_at END,
              pointer_pty_id = CASE WHEN pointer_enter_pending = 0 THEN NULL ELSE pointer_pty_id END,
              pointer_process_incarnation =
                CASE WHEN pointer_enter_pending = 0 THEN NULL ELSE pointer_process_incarnation END
        WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'`
    )
    .run(`dispatch:${toDispatchId}`, chat ? 1 : 0, `dispatch:${fromDispatchId}`)
  // Until the follow-up is ready, a restart must find this mail on it.
  markUnreadFollowUpMail(db, toDispatchId)
}

/** A chat worker, assigned by session or started by Orca, gets mail whole rather than a pointer at `check`. */
export function receivesMailWhole(assigneeHandle: string | null | undefined): boolean {
  return (
    parseOrcaSessionAddress(assigneeHandle) !== null || isStructuredWorkerHandle(assigneeHandle)
  )
}

/** Mail a follow-up held from before it started is what its Task pointed at; only newer mail starts another. */
export function hasNewUnreadFollowUpMail(db: OrchestrationDb, dispatchId: string): boolean {
  return Boolean(
    db.db
      .prepare(
        `SELECT 1 FROM dispatch_contexts WHERE id = ? AND EXISTS (${UNREAD_FOLLOW_UP_MAIL_SQL}
           AND (dispatch_contexts.follow_up_of_dispatch_id IS NULL
             OR messages.created_at >= dispatch_contexts.created_at))`
      )
      .get(dispatchId)
  )
}

export function clearFollowUpMail(db: OrchestrationDb, dispatchId: string): void {
  db.db
    .prepare('UPDATE dispatch_contexts SET follow_up_mail_at = NULL WHERE id = ?')
    .run(dispatchId)
}

export function listDispatchesWithFollowUpMail(db: OrchestrationDb): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this projection selects exactly the id column.
  const rows = db.db
    .prepare('SELECT id FROM dispatch_contexts WHERE follow_up_mail_at IS NOT NULL')
    .all() as { id: string }[]
  return rows.map((row) => row.id)
}

/** The worker resource Orca still holds for a pane, whose conversation a provider-session change moves. */
export function findHeldWorkerResourceForPane(
  db: OrchestrationDb,
  paneKey: string
): WorkerTerminalResourceRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
  return db.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}, process_boot_id FROM worker_terminal_resources
        WHERE pane_key = +? AND ownership_state != 'released' ORDER BY updated_at DESC LIMIT 1`
    )
    .get(paneKey) as WorkerTerminalResourceRow | undefined
}
