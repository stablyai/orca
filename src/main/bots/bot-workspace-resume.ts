import { randomUUID } from 'node:crypto'
import { botGroupRoom, WORKSPACE_SESSION, type BotGroupTurn } from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  readWorkspace,
  workspaceSession,
  verifyWorkspacePost
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import {
  assertWorkspacePostOpen,
  resumeTicket
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import {
  resolveTarget,
  type WorkspaceAuthority
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-authority'
import { authorityOf, catalog, checkExisting } from './bot-group-workspace-host'
import { formatWorkspaceDistinctLabel } from './workspace-plan'
import { deliverApprovedResume } from './bot-group-delivery'
import type { BotGroupRuntime } from './bot-group-runtime'

type Request = {
  groupId: string
  threadId?: string
  rootId: string
  operationId: string
  approval?: string
}
const epoch = randomUUID()
function refused(): never {
  throw new BotFailureError('groupRequestUnverifiable')
}

async function validate(groups: BotGroupRuntime, r: Request, auth: WorkspaceAuthority) {
  const group = groups.store.get(r.groupId)
  const root = groups.store.message(r.rootId)
  const turn = root?.turns.find((t) => t.operationId === r.operationId)
  if (
    !root ||
    !turn ||
    turn.revoked ||
    turn.reply ||
    root.rootRequestId ||
    root.groupId !== r.groupId ||
    root.threadId !== r.threadId ||
    root.author.kind !== 'owner' ||
    root.automationRun ||
    root.command ||
    root.memorySource ||
    !auth.canManage(group)
  ) {
    return refused()
  }
  const original = workspaceSession(groups.db, turn.sessionId)
  const member = botGroupRoom(group, r.threadId).members.find((m) => m.botId === turn.botId)
  if (
    !original ||
    original.groupId !== r.groupId ||
    original.roomId !== (r.threadId ?? r.groupId) ||
    original.botId !== turn.botId ||
    !member ||
    member.sessionId !== original.member ||
    (member.stoppedThroughSequence ?? 0) >= root.sequence
  ) {
    return refused()
  }
  const current = readWorkspace(groups.db, r.groupId)
  if (!current.target) {
    return refused()
  }
  const currentRestricted =
    current.target.readOnlySeats?.includes(original.member) ||
    group.members.some(
      (m) => m.botId === turn.botId && current.target?.readOnlySeats?.includes(m.sessionId)
    )
  if (currentRestricted) {
    return refused()
  }
  const ticket = resumeTicket(groups.db, turn.sessionId, r.operationId)
  if (typeof ticket !== 'string') {
    return refused()
  }
  assertWorkspacePostOpen(groups.db, [turn], r.groupId, original.roomId, true)
  verifyWorkspacePost(groups.db, original, root.id, root.id)
  const target = await resolveTarget(auth, group, original.target, original)
  const { readOnlySeats, ...location } = original.target
  if (
    turn.sessionId.startsWith(`${WORKSPACE_SESSION}ro-`) ||
    readOnlySeats?.includes(original.member) ||
    JSON.stringify(target) !== JSON.stringify(location)
  ) {
    return refused()
  }
  let originalWorkspace: string | undefined
  try {
    const visible = catalog(groups)
    const row = visible.find((f) => f.id === original.target.id && f.path === original.target.path)
    originalWorkspace =
      row && !row.name.includes('/') ? formatWorkspaceDistinctLabel(visible, row) : undefined
  } catch {
    originalWorkspace = undefined
  }
  const currentPermission = 'write-ask'
  const request = JSON.stringify([
    epoch,
    root.id,
    root.sequence,
    root.text,
    root.images,
    turn.agent,
    original,
    ticket,
    group.revision,
    current.revision,
    current.target.readOnlySeats ?? []
  ])
  return { root, turn, ticket, request, original, originalWorkspace, currentPermission }
}

/** Only the desktop owner can ask for and then approve this exact stored operation.
 * Preserve the existing message and its original snapshot. A separate namespace of
 * negative revisions avoids collisions with current and future binding generations. */
export async function resumeWorkspace(groups: BotGroupRuntime, r: Request) {
  const result = await runKeyedSerializedOperation(groups.queues, r.groupId, async () => {
    const auth = await authorityOf(groups)
    const first = await validate(groups, r, auth)
    await checkExisting(groups, first.original.target.id, first.original.target.path)
    const { db } = groups.db
    const { root, turn, ticket, request, original, originalWorkspace, currentPermission } =
      await validate(groups, r, auth)
    if (first.request !== request) {
      return refused()
    }
    const now = Date.now()
    if (!r.approval) {
      const approval = randomUUID()
      const row = db
        .prepare(`INSERT INTO bot_workspace_resume(source_op,root,source,ticket,approval,fresh,revision,request,expiry)
     VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(source_op) DO UPDATE SET ticket=excluded.ticket,approval=excluded.approval,request=excluded.request,
     fresh=excluded.fresh,expiry=excluded.expiry WHERE op IS NULL AND root=excluded.root AND source=excluded.source AND (ticket=excluded.ticket OR expiry=0)`)
        .run(
          r.operationId,
          root.id,
          turn.sessionId,
          ticket,
          approval,
          WORKSPACE_SESSION + randomUUID(),
          original.revision,
          request,
          now + 60000
        )
      if (Number(row.changes) !== 1) {
        return refused()
      }
      return { approval, originalWorkspace, currentPermission }
    }
    const operationId = mintAgentSessionOperationId(now)
    let fresh!: BotGroupTurn
    groups.store.transaction(() => {
      const offer = db
        .prepare(`UPDATE bot_workspace_resume SET op=? WHERE approval=? AND source_op=? AND root=? AND source=?
        AND request=? AND ticket=? AND expiry>? AND op IS NULL RETURNING fresh,rowid`)
        .get(
          operationId,
          r.approval ?? '',
          r.operationId,
          root.id,
          turn.sessionId,
          request,
          ticket,
          now
        )
      if (!offer) {
        return refused()
      }
      const sessionId = String(offer.fresh)
      db.prepare(`INSERT INTO bot_group_workspace_sessions(session_id,service_id,group_id,room_id,bot_id,member,revision,target)
       VALUES(?,?,?,?,?,?,?,?)`).run(
        sessionId,
        original.serviceId,
        original.groupId,
        original.roomId,
        turn.botId,
        original.member,
        -Number(offer.rowid),
        JSON.stringify(original.target)
      )
      db.prepare('INSERT INTO bot_group_operations(operation_id,message_id) VALUES(?,?)').run(
        operationId,
        root.id
      )
      fresh = {
        operationId,
        sessionId,
        botId: turn.botId,
        botName: turn.botName,
        agent: turn.agent,
        avatar: turn.avatar,
        workspaceMemberSessionId: original.member
      }
      groups.store.update({ ...root, turns: [...root.turns, fresh] })
    })
    groups.changed(root.groupId)
    const message = groups.store.message(root.id)
    if (!message) {
      return refused()
    }
    return { operationId, message, fresh }
  })
  // A synchronous reply settles through this same room queue. Never wait for it
  // inside the reservation. The CAS above stays consumed even on lost replies.
  if (!('fresh' in result) || !result.fresh) {
    return {
      approval: result.approval,
      originalWorkspace: result.originalWorkspace,
      currentPermission: result.currentPermission
    }
  }
  if (!(await deliverApprovedResume(groups, result.message, result.fresh))) {
    return refused()
  }
  return { operationId: result.operationId }
}
