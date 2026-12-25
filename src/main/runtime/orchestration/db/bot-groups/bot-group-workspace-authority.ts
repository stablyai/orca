import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  WORKSPACE_SESSION,
  botGroupRoom,
  type BotGroup
} from '../../../../../shared/bots/bot-group'
import { BotGroupSchema } from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection as Connection } from '../orchestration-db'
import * as stops from './bot-group-workspace-stops'
const targetSchema = lazyZodSchema(() =>
  z.object({
    serviceId: z.string().min(1),
    kind: z.enum(['folder', 'folder-project']),
    id: z.string().min(1)
  })
)
export const bindingSchema = lazyZodSchema(() =>
  z.object({
    serviceId: z.string().min(1),
    kind: z.enum(['folder', 'folder-project']),
    id: z.string().min(1),
    path: z.string().min(1),
    device: z.string(),
    inode: z.string(),
    readOnlySeats: z.array(z.string()).optional()
  })
)
export type WorkspaceTarget = z.infer<typeof targetSchema>
type Binding = z.infer<typeof bindingSchema>
export type WorkspaceExecution = {
  serviceId: string
  groupId: string
  roomId: string
  botId: string
  member: string
  sessionId: string
  revision: number
  target: Binding
}
export type WorkspaceAuthority = {
  serviceId: string
  canManage: (group: BotGroup) => boolean
  resolve: (
    target: WorkspaceTarget
  ) => { path: string; visible: boolean; local: boolean; isHome: boolean } | undefined
  canExecute: (
    group: BotGroup,
    botId: string,
    target: WorkspaceTarget,
    seat: string,
    sessionId: string
  ) => boolean
}

export function validateTargetAuthority(
  authority: WorkspaceAuthority,
  group: BotGroup,
  raw: WorkspaceTarget,
  execution?: WorkspaceExecution
) {
  const target = targetSchema.parse(raw)
  const row = authority.resolve(target)
  if (
    !row?.local ||
    !row.visible ||
    row.isHome ||
    target.serviceId !== authority.serviceId ||
    target.id === `folder:${group.folderWorkspaceId}` ||
    !isAbsolute(row.path)
  ) {
    throw new Error('The workspace is unavailable on this device.')
  }
  if (target.kind === 'folder') {
    if (!target.id.startsWith('folder:') || !z.uuid().safeParse(target.id.slice(7)).success) {
      throw new Error('Invalid folder workspace.')
    }
  } else {
    const prefix = target.id.indexOf('::')
    const suffix = target.id.lastIndexOf('::workspace:')
    if (
      prefix <= 0 ||
      suffix <= prefix ||
      target.id.slice(prefix + 2, suffix) !== row.path ||
      !z.uuid().safeParse(target.id.slice(suffix + 12)).success
    ) {
      throw new Error('The folder project instance changed.')
    }
  }
  if (
    execution &&
    !authority.canExecute(group, execution.botId, target, execution.member, execution.sessionId)
  ) {
    throw new Error('Workspace access is no longer authorized.')
  }
  return { target, row }
}

export async function resolveTarget(
  authority: WorkspaceAuthority,
  group: BotGroup,
  raw: WorkspaceTarget,
  execution?: WorkspaceExecution
): Promise<Binding> {
  const { target, row } = validateTargetAuthority(authority, group, raw, execution)
  const { path, stats } = await (async () => {
    try {
      const path = await realpath(row.path)
      return { path, stats: await stat(path, { bigint: true }) }
    } catch {
      throw new Error('The workspace is missing or inaccessible.')
    }
  })()
  if (!stats.isDirectory() || path !== row.path) {
    throw new Error('The workspace directory changed.')
  }
  return { ...target, path, device: String(stats.dev), inode: String(stats.ino) }
}

export function parseSeats(raw: unknown) {
  return z.array(z.tuple([z.string(), z.string(), z.string()])).parse(JSON.parse(String(raw)))
}

export function verifyWorkspacePost(
  { db }: Connection,
  route: WorkspaceExecution,
  messageId?: string,
  rootId?: string
) {
  route = stops.verifiedSource({ db }, route, rootId)
  const match = db
    .prepare(`SELECT p.members FROM bot_group_workspace_posts p
 JOIN bot_group_workspace_posts r ON r.message_id=p.root_id AND r.root_id=r.message_id
 AND r.group_id=p.group_id AND r.room_id=p.room_id AND r.service_id=p.service_id
 AND r.revision=p.revision AND r.target=p.target AND r.members=p.members
 WHERE p.group_id=? AND p.room_id=? AND p.service_id=? AND p.revision=? AND p.target=?
 AND (? IS NULL OR p.message_id=?) AND (? IS NULL OR r.message_id=?)
 AND EXISTS (SELECT 1 FROM json_each(r.members) seat WHERE json_extract(seat.value,'$[2]')=?) LIMIT 1`)
    .get(
      route.groupId,
      route.roomId,
      route.serviceId,
      route.revision,
      JSON.stringify(route.target),
      messageId ?? null,
      messageId ?? null,
      rootId ?? null,
      rootId ?? null,
      route.sessionId
    )
  if (
    !match ||
    !parseSeats(match.members).some(
      ([bot, member, session]) =>
        bot === route.botId && member === route.member && session === route.sessionId
    )
  ) {
    throw new Error('The original request and execution workspace disagree.')
  }
}

export function readWorkspaceGroup({ db }: Connection, id: string) {
  const record = db.prepare('SELECT record FROM bot_groups WHERE id=?').get(id)?.record
  const group = BotGroupSchema.parse(JSON.parse(String(record)))
  if (group.id !== id) {
    throw new Error('The group could not be verified.')
  }
  return group
}

export function authorizeWorkspaceRecord(
  conn: Connection,
  authority: WorkspaceAuthority,
  sessionId: string
) {
  const route = workspaceSession(conn, sessionId)
  if (!route) {
    throw new Error('No active group workspace session.')
  }
  const group = readWorkspaceGroup(conn, route.groupId)
  const restricted =
    route.target.readOnlySeats?.includes(route.member) ||
    group.members.some(
      (m) => m.botId === route.botId && route.target.readOnlySeats?.includes(m.sessionId)
    )
  if (route.sessionId.startsWith(`${WORKSPACE_SESSION}ro-`) !== restricted) {
    throw new Error('Workspace seat access changed.')
  }
  stops.assertWorkspaceOpen(conn, route)
  const room = botGroupRoom(group, route.roomId === group.id ? undefined : route.roomId)
  if (
    route.serviceId !== authority.serviceId ||
    !room.members.some((m) => m.botId === route.botId && m.sessionId === route.member)
  ) {
    throw new Error('Group membership or service identity changed.')
  }
  verifyWorkspacePost(conn, route)
  const { row } = validateTargetAuthority(authority, group, route.target, route)
  if (row.path !== route.target.path) {
    throw new Error('The original workspace is no longer mounted.')
  }
  return { route, group }
}

export async function authorizeWorkspace(
  conn: Connection,
  authority: WorkspaceAuthority,
  sessionId: string
) {
  const { route, group } = authorizeWorkspaceRecord(conn, authority, sessionId)
  const checked = await resolveTarget(authority, group, route.target, route)
  if (
    checked.path !== route.target.path ||
    checked.device !== route.target.device ||
    checked.inode !== route.target.inode
  ) {
    throw new Error('The original workspace is no longer mounted.')
  }
  return route
}

export function workspaceSession({ db }: Connection, sessionId: string): WorkspaceExecution | null {
  const row = db
    .prepare('SELECT * FROM bot_group_workspace_sessions WHERE session_id=?')
    .get(sessionId)
  if (!row) {
    return null
  }
  return {
    serviceId: String(row.service_id),
    groupId: String(row.group_id),
    roomId: String(row.room_id),
    botId: String(row.bot_id),
    member: String(row.member),
    revision: Number(row.revision),
    sessionId,
    target: bindingSchema.parse(JSON.parse(String(row.target)))
  }
}
