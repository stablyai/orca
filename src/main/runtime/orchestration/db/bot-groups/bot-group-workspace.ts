import * as stops from './bot-group-workspace-stops'
import {
  authorizeWorkspace,
  authorizeWorkspaceRecord,
  bindingSchema,
  parseSeats,
  readWorkspaceGroup as readGroup,
  resolveTarget,
  validateTargetAuthority,
  verifyWorkspacePost,
  workspaceSession,
  type WorkspaceAuthority,
  type WorkspaceTarget,
  type WorkspaceExecution
} from './bot-group-workspace-authority'
export { authorizeWorkspace, authorizeWorkspaceRecord, verifyWorkspacePost, workspaceSession }
export type { WorkspaceAuthority, WorkspaceExecution, WorkspaceTarget }
export { WORKSPACE_SESSION } from '../../../../../shared/bots/bot-group'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  WORKSPACE_SESSION,
  botGroupRoom,
  type BotGroupMessage
} from '../../../../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../../../../shared/concurrency/keyed-serialized-operations'
import type { OrchestrationDbConnection } from '../orchestration-db'

type Connection = OrchestrationDbConnection
type Post = Omit<BotGroupMessage, 'sequence'>
export const ensureWorkspaceTables = stops.ensureWorkspaceTables
export function readWorkspace({ db }: Connection, groupId: string) {
  const row = db.prepare('SELECT * FROM bot_group_workspaces WHERE group_id=?').get(groupId)
  return {
    serviceId: row ? String(row.service_id) : 'local',
    revision: row ? Number(row.revision) : 0,
    target: row && row.target !== null ? bindingSchema.parse(JSON.parse(String(row.target))) : null
  }
}

export function setWorkspace(
  groups: { db: Connection; queues: Map<string, Promise<void>> },
  authority: WorkspaceAuthority,
  groupId: string,
  target: WorkspaceTarget | null,
  expected: number,
  requestedSeats?: readonly string[],
  stopRestricted?: (ticket: string) => Promise<void>
) {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    z.uuid().parse(groupId)
    if (
      !authority.serviceId ||
      !Number.isSafeInteger(expected) ||
      expected < 0 ||
      expected >= Number.MAX_SAFE_INTEGER
    ) {
      throw new Error('conflict')
    }
    const { db } = groups.db
    const preGroup = readGroup(groups.db, groupId)
    if (!authority.canManage(preGroup)) {
      throw new Error('Group management permission is required.')
    }
    const verified = target ? await resolveTarget(authority, preGroup, target) : null
    let committed = false
    db.exec('SAVEPOINT group_workspace')
    try {
      const group = readGroup(groups.db, groupId)
      if (!authority.canManage(group)) {
        throw new Error('Group management permission is required.')
      }
      if (target && verified) {
        const { row } = validateTargetAuthority(authority, group, target)
        if (row.path !== verified.path) {
          throw new Error('The workspace directory changed.')
        }
      }
      const prior = readWorkspace(groups.db, groupId).target?.readOnlySeats ?? []
      const readOnlySeats =
        requestedSeats ??
        (verified ? (readWorkspace(groups.db, groupId).target?.readOnlySeats ?? []) : [])
      if (
        readOnlySeats.length &&
        (!verified || readOnlySeats.some((id) => !group.members.some((m) => m.sessionId === id)))
      ) {
        throw new Error('conflict')
      }
      const serialized = verified
        ? JSON.stringify({
            ...verified,
            ...(readOnlySeats.length ? { readOnlySeats: [...new Set(readOnlySeats)].sort() } : {})
          })
        : null
      const change =
        expected === 0
          ? db
              .prepare(
                'INSERT OR IGNORE INTO bot_group_workspaces(service_id,group_id,revision,target) VALUES(?,?,1,?)'
              )
              .run(authority.serviceId, groupId, serialized)
          : db
              .prepare(
                'UPDATE bot_group_workspaces SET target=?,revision=revision+1 WHERE group_id=? AND service_id=? AND revision=?'
              )
              .run(serialized, groupId, authority.serviceId, expected)
      if (Number(change.changes) !== 1) {
        throw new Error('conflict')
      }
      const result = readWorkspace(groups.db, groupId)
      const restricted = group.members.filter(
        (m) => readOnlySeats.includes(m.sessionId) && !prior.includes(m.sessionId)
      )
      const ticket = stops.restrictSeats(groups.db, groupId, restricted)
      db.exec('RELEASE group_workspace')
      committed = true
      if (ticket) {
        if (!stopRestricted) {
          return { ...result, pendingStop: true }
        }
        await stopRestricted(ticket)
      }
      return result
    } catch (error) {
      if (!committed) {
        db.exec('ROLLBACK TO group_workspace; RELEASE group_workspace')
      }
      throw error
    }
  })
}

export function freezeWorkspace(conn: Connection, post: Post): Post {
  const { db } = conn
  const roomId = post.threadId ?? post.groupId
  const rootId = post.rootRequestId ?? post.id
  const root =
    rootId === post.id
      ? undefined
      : db.prepare('SELECT * FROM bot_group_workspace_posts WHERE message_id=?').get(rootId)
  if (
    root &&
    (root.group_id !== post.groupId || root.room_id !== roomId || root.root_id !== rootId)
  ) {
    throw new Error('The original request belongs to another room.')
  }
  const current = readWorkspace(conn, post.groupId)
  if (!root && rootId !== post.id && current.revision > 0) {
    throw new Error('The original workspace could not be verified.')
  }
  const revision = root ? Number(root.revision) : current.revision
  const serviceId = root ? String(root.service_id) : current.serviceId
  const target = root
    ? root.target === null
      ? null
      : bindingSchema.parse(JSON.parse(String(root.target)))
    : current.target
  const serialized = target ? JSON.stringify(target) : null
  if (target && post.remoteAsks?.length) {
    throw new Error('Remote workspace permissions could not be verified.')
  }
  stops.assertWorkspacePostOpen(conn, post.turns, post.groupId, roomId, !!target)
  const members = post.turns.map((t) => [t.botId, t.sessionId])
  db.prepare(
    'INSERT INTO bot_group_workspace_posts(message_id,group_id,room_id,root_id,service_id,revision,target,members) VALUES (?,?,?,?,?,?,?,?)'
  ).run(
    post.id,
    post.groupId,
    roomId,
    rootId,
    serviceId,
    revision,
    serialized,
    JSON.stringify(members)
  )
  if (!target) {
    if (post.workspaceRead) {
      throw new Error('Missing read target.')
    }
    if (post.turns.some((turn) => turn.sessionId.startsWith(WORKSPACE_SESSION))) {
      throw new Error('The original workspace could not be verified.')
    }
    return post
  }
  const group = readGroup(conn, post.groupId)
  const room = botGroupRoom(group, post.threadId)
  if (
    post.workspaceRead &&
    (root ||
      post.threadId ||
      post.author.kind !== 'owner' ||
      post.turns.length !== 1 ||
      post.turns[0].sessionId !== post.workspaceRead.seat ||
      post.workspaceRead.revision !== revision ||
      !target.readOnlySeats?.includes(post.workspaceRead.seat))
  ) {
    throw new Error('Invalid read request.')
  }
  const seats = root
    ? parseSeats(root.members)
    : room.members.map((seat) => {
        const keys = [post.groupId, roomId, seat.botId, seat.sessionId, serviceId, revision]
        const existing = db
          .prepare(
            'SELECT session_id,target FROM bot_group_workspace_sessions WHERE group_id=? AND room_id=? AND bot_id=? AND member=? AND service_id=? AND revision=?'
          )
          .get(...keys)
        if (existing && existing.target !== serialized) {
          throw new Error('The original group workspace changed.')
        }
        const restricted =
          target.readOnlySeats?.includes(seat.sessionId) ||
          !!group.members.some(
            (m) => m.botId === seat.botId && target.readOnlySeats?.includes(m.sessionId)
          )
        const sessionId = existing
          ? String(existing.session_id)
          : WORKSPACE_SESSION + (restricted ? 'ro-' : '') + randomUUID()
        if (!existing) {
          db.prepare(
            'INSERT INTO bot_group_workspace_sessions(group_id,room_id,bot_id,member,service_id,revision,session_id,target) VALUES(?,?,?,?,?,?,?,?)'
          ).run(...keys, sessionId, serialized)
          // No backfill. Only an allocation made in this transaction can prove non-start.
          db.prepare('INSERT INTO bot_workspace_unopened VALUES(?,?,?,?,?,?,?)').run(
            sessionId,
            ...keys
          )
        }
        return [seat.botId, seat.sessionId, sessionId]
      })
  db.prepare('UPDATE bot_group_workspace_posts SET members=? WHERE message_id=?').run(
    JSON.stringify(seats),
    post.id
  )
  const turns = post.turns.map((turn) => {
    const seat = room.members.find((m) => m.botId === turn.botId)
    const sessionId = seats.find(
      ([bot, member]) => bot === turn.botId && member === seat?.sessionId
    )?.[2]
    if (
      !seat ||
      !sessionId ||
      (turn.sessionId !== sessionId && (turn.mailbox || turn.sessionId !== seat.sessionId))
    ) {
      throw new Error('The original group member changed.')
    }
    const route = workspaceSession(conn, sessionId)
    if (!route || route.botId !== turn.botId || route.member !== seat.sessionId) {
      throw new Error('Missing original workspace session.')
    }
    stops.assertWorkspaceOpen(conn, route)
    verifyWorkspacePost(conn, route, post.id, rootId)
    return { ...turn, sessionId, workspaceMemberSessionId: seat.sessionId }
  })
  return { ...post, turns }
}

export const claimWorkspaceOpening = stops.claimWorkspaceOpening
