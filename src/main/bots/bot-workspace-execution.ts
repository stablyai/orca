import {
  getBotGroupMessage,
  getBotGroupOperationMessage,
  getBotGroupWorkerOperation
} from '../runtime/orchestration/db/bot-groups/bot-group-messages-db'
import { getBotGroup } from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { botGroupRoom, WORKSPACE_WORKER } from '../../shared/bots/bot-group'
import { isLocalBotHomeDirectory } from '../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import type { StructuredAgentSessionCreateIntentInput } from '../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import {
  authorizeWorkspace,
  authorizeWorkspaceRecord,
  claimWorkspaceOpening,
  verifyWorkspacePost,
  type WorkspaceExecution,
  type WorkspaceAuthority,
  WORKSPACE_SESSION
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { recordWorkspaceLaunchEntity } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'

type Host = WorkspaceAuthority & {
  botHome: (id: string) => { workspaceId: string; agent: string } | undefined
  allowWorker: (botId: string, agent: string | undefined) => boolean
}
const policies = new WeakMap<OrchestrationDbConnection, Host>()

/** Installed only by a host that can recheck both the group and the local project. */
export function installWorkspaceHost(db: OrchestrationDbConnection, host: Host) {
  policies.set(db, host)
  return () => {
    if (policies.get(db) === host) {
      policies.delete(db)
    }
  }
}
function checkExecutionLineage(
  db: OrchestrationDbConnection,
  authority: Host,
  sessionId: string,
  parent: string,
  worker: ReturnType<typeof readWorker> | null,
  route: WorkspaceExecution
) {
  const cutoff = stopSequence(db, route)
  if (
    cutoff &&
    !db.db
      .prepare(`SELECT 1 FROM bot_group_workspace_posts p JOIN bot_group_messages r ON r.id=p.root_id
  JOIN bot_group_messages m ON m.id=p.message_id, json_each(m.record,'$.turns') t
  WHERE p.group_id=? AND p.room_id=? AND r.sequence>? AND json_extract(t.value,'$.sessionId')=? LIMIT 1`)
      .get(route.groupId, route.roomId, cutoff, parent)
  ) {
    throw new Error('The parent group request was stopped.')
  }
  if (worker) {
    assertWorkerOrigin(db, route, worker.dispatch)
  }
  if (parent !== sessionId && !authority.allowWorker(route.botId, 'codex')) {
    throw new Error('Worker permission is no longer available.')
  }
  const identity = authority.botHome(route.botId)
  if (!identity) {
    throw new Error('The original bot is no longer available.')
  }
  return { route, identity }
}

export function workspaceExecution(db: OrchestrationDbConnection, sessionId: string) {
  const authority = policies.get(db)
  if (!authority) {
    throw new Error('No host can verify this group workspace. Execution stopped.')
  }
  const worker = sessionId.startsWith(WORKSPACE_WORKER) ? readWorker(db, sessionId) : null
  const parent = worker?.parent ?? sessionId
  const { route } = authorizeWorkspaceRecord(db, authority, parent)
  return checkExecutionLineage(db, authority, sessionId, parent, worker, route)
}

export async function verifyWorkspaceExecutionOnDisk(
  db: OrchestrationDbConnection,
  sessionId: string
) {
  const authority = policies.get(db)
  if (!authority) {
    throw new Error('No host can verify this group workspace. Execution stopped.')
  }
  const worker = sessionId.startsWith(WORKSPACE_WORKER) ? readWorker(db, sessionId) : null
  const parent = worker?.parent ?? sessionId
  const route = await authorizeWorkspace(db, authority, parent)
  return checkExecutionLineage(db, authority, sessionId, parent, worker, route)
}
export async function workspaceLaunch(
  db: OrchestrationDbConnection,
  sessionId: string,
  workspaceId: string,
  agent: string
): Promise<string> {
  const { route, identity } = await verifyWorkspaceExecutionOnDisk(db, sessionId)
  const expected = sessionId.startsWith(WORKSPACE_WORKER) ? route.target.id : identity.workspaceId
  if (workspaceId !== expected || agent !== identity.agent) {
    throw new Error('The original bot or provider changed.')
  }
  // Direct native opens must also retire the reservation before exposing a directory.
  if (sessionId.startsWith(WORKSPACE_SESSION) && claimWorkspaceOpening(db, sessionId)) {
    await verifyWorkspaceExecutionOnDisk(db, sessionId)
  }
  await recordWorkspaceLaunchEntity(db, sessionId, route.target.path)
  return route.target.path
}
export function workspaceWorker(
  db: OrchestrationDbConnection,
  sessionId: string | undefined,
  agent: string | undefined
) {
  if (!sessionId?.startsWith(WORKSPACE_WORKER) && !sessionId?.startsWith(WORKSPACE_SESSION)) {
    return
  }
  const { route } = workspaceExecution(db, sessionId)
  if (
    route.sessionId.startsWith(`${WORKSPACE_SESSION}ro-`) ||
    route.target.readOnlySeats?.includes(route.member) ||
    !policies.get(db)?.allowWorker(route.botId, agent)
  ) {
    throw new Error('Cannot verify worker permissions for this workspace.')
  }
  return `id:${route.target.id}`
}

export async function resolveCreateGroupLaunchDirectory(
  db: () => OrchestrationDbConnection,
  input: StructuredAgentSessionCreateIntentInput,
  botFolderId: string | undefined,
  botHome: string | undefined,
  floatingFallback: () => Promise<string | undefined>
): Promise<string | undefined> {
  const groupDir = await groupLaunchDirectory(db, input, botFolderId, botHome)
  if (groupDir) {
    return groupDir
  }
  if (botHome && isLocalBotHomeDirectory(botHome)) {
    return botHome
  }
  return floatingFallback()
}

export async function groupLaunchDirectory(
  db: () => OrchestrationDbConnection,
  input: StructuredAgentSessionCreateIntentInput,
  botFolderId: string | undefined,
  botHome: string | undefined
): Promise<string | undefined> {
  if (input.envelope.sessionId.startsWith(WORKSPACE_WORKER)) {
    const conn = db()
    const session = input.envelope.sessionId
    if (
      input.forkFrom ||
      input.resumeFrom ||
      input.callerKey !== readWorker(conn, session).caller ||
      !input.worktree.startsWith('id:')
    ) {
      throw new Error('Invalid group worker dispatch.')
    }
    return workspaceLaunch(conn, session, input.worktree.slice(3), input.agent)
  }
  if (!input.envelope.sessionId.startsWith(WORKSPACE_SESSION)) {
    return
  }
  if (input.forkFrom || input.resumeFrom || !botFolderId || !isLocalBotHomeDirectory(botHome)) {
    throw new Error('The group execution requires its original bot home.')
  }
  const { route } = await verifyWorkspaceExecutionOnDisk(db(), input.envelope.sessionId)
  if (input.callerKey !== `bot:${route.botId}`) {
    throw new Error('The workspace must be opened by its original bot.')
  }
  return workspaceLaunch(db(), input.envelope.sessionId, `folder:${botFolderId}`, input.agent)
}

export function verifyWorkspacePeer(db: OrchestrationDbConnection, source: string, target: string) {
  if (!source.startsWith(WORKSPACE_SESSION) && !target.startsWith(WORKSPACE_SESSION)) {
    return
  }
  const a = workspaceExecution(db, source).route
  const b = workspaceExecution(db, target).route
  if (
    a.groupId !== b.groupId ||
    a.roomId !== b.roomId ||
    a.revision !== b.revision ||
    a.serviceId !== b.serviceId ||
    a.target.id !== b.target.id
  ) {
    throw new Error('The other member needs the same authorized group workspace.')
  }
}

function readWorker({ db }: OrchestrationDbConnection, sessionId: string) {
  const row = db
    .prepare(
      'SELECT parent_session_id,dispatch_id FROM bot_group_workspace_workers WHERE session_id=?'
    )
    .get(sessionId)
  if (!row) {
    throw new Error('Missing group worker origin.')
  }
  return {
    dispatch: String(row.dispatch_id),
    parent: String(row.parent_session_id),
    caller: `trusted-local:orchestration:${String(row.dispatch_id)}`
  }
}

/** Every descendant shares the original operation. Store the root execution seat
 * on each registration so every stop and recovery inventories the entire tree. */
export function inheritedWorkerOperation(conn: OrchestrationDbConnection, parent?: string) {
  if (!parent?.startsWith(WORKSPACE_WORKER)) {
    return null
  }
  workspaceExecution(conn, parent)
  return getBotGroupWorkerOperation.call(conn, readWorker(conn, parent).dispatch)
}

/** Retaining an existing worker never transfers the seat to a new operation. */
export function verifyRetainedGroupWorker(
  conn: OrchestrationDbConnection,
  parent: string,
  retained: string,
  operation: string,
  ownerDispatch: string,
  previousDispatch: string
) {
  if (
    !retained.startsWith(WORKSPACE_WORKER) ||
    inheritedWorkerOperation(conn, retained) !== operation ||
    getBotGroupWorkerOperation.call(conn, ownerDispatch) !== operation ||
    getBotGroupWorkerOperation.call(conn, previousDispatch) !== operation ||
    workspaceExecution(conn, parent).route.sessionId !==
      workspaceExecution(conn, retained).route.sessionId
  ) {
    throw new Error('This worker belongs to a different group request.')
  }
}

export function bindGroupWorker(
  conn: OrchestrationDbConnection,
  parent: string,
  session: string,
  dispatch: string,
  id: string,
  agent: string
) {
  if (
    !session.startsWith(WORKSPACE_WORKER) ||
    workspaceWorker(conn, parent, agent) !== `id:${id}`
  ) {
    throw new Error('Worker target does not match the original group request.')
  }
  const route = workspaceExecution(conn, parent).route
  const inherited = inheritedWorkerOperation(conn, parent)
  if (
    parent.startsWith(WORKSPACE_WORKER) &&
    (!inherited || inherited !== getBotGroupWorkerOperation.call(conn, dispatch))
  ) {
    throw new Error('Nested worker lost the original operation.')
  }
  assertWorkerOrigin(conn, route, dispatch)
  conn.db
    .prepare(
      'INSERT INTO bot_group_workspace_workers(session_id,parent_session_id,dispatch_id) VALUES(?,?,?)'
    )
    .run(session, route.sessionId, dispatch)
}

function stopSequence(db: OrchestrationDbConnection, route: WorkspaceExecution) {
  const group = getBotGroup.call(db, route.groupId)
  const seat = botGroupRoom(
    group,
    route.roomId === route.groupId ? undefined : route.roomId
  ).members.find((m) => m.botId === route.botId && m.sessionId === route.member)
  if (!seat) {
    throw new Error('The group worker lost its original member.')
  }
  return seat.stoppedThroughSequence ?? 0
}

function assertWorkerOrigin(
  db: OrchestrationDbConnection,
  route: WorkspaceExecution,
  dispatch: string
) {
  const op = getBotGroupWorkerOperation.call(db, dispatch)
  const post = op && getBotGroupOperationMessage.call(db, op)
  const root = post && getBotGroupMessage.call(db, post.rootRequestId ?? post.id)
  if (
    !post ||
    !root ||
    root.groupId !== route.groupId ||
    (root.threadId ?? root.groupId) !== route.roomId ||
    root.sequence <= stopSequence(db, route) ||
    !post.turns.some(
      (t) =>
        t.operationId === op &&
        t.sessionId === route.sessionId &&
        t.botId === route.botId &&
        !t.revoked &&
        t.error === undefined
    )
  ) {
    throw new Error('The original group worker request was stopped or could not be verified.')
  }
  verifyWorkspacePost(db, route, post.id, root.id)
}
