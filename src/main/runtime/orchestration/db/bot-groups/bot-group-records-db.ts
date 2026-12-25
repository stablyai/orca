import {
  BotGroupSchema,
  LegacyBotGroupSchema,
  type LegacyBotGroup,
  type BotGroup
} from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'

export function parseRecord(record: unknown): unknown {
  try {
    return JSON.parse(String(record))
  } catch {
    return null
  }
}

export function readRecords(
  conn: OrchestrationDbConnection,
  strict = false,
  possibleSessionId?: string
): (BotGroup | LegacyBotGroup)[] {
  // Only Unicode escapes can encode a letter, digit, underscore or hyphen in a JSON string.
  const simpleId = possibleSessionId !== undefined && /^[\w-]+$/.test(possibleSessionId)
  const groups: (BotGroup | LegacyBotGroup)[] = []
  for (const row of conn.db.prepare('SELECT id, record FROM bot_groups ORDER BY rowid').all()) {
    if (
      !strict &&
      possibleSessionId !== undefined &&
      typeof row.record === 'string' &&
      !row.record.includes(possibleSessionId) &&
      (!row.record.includes('\\') || (simpleId && !row.record.includes('\\u')))
    ) {
      continue
    }
    const record = parseRecord(row.record)
    const group =
      BotGroupSchema.safeParse(record).data ?? LegacyBotGroupSchema.safeParse(record).data
    if (group && group.id === row.id) {
      groups.push(group)
    } else if (strict) {
      throw new Error('Could not verify all group home folders.')
    }
  }
  return groups
}

export type GroupPermissionSeatRow = {
  roomId: string
  botId: string
  member: string
  sessionId: string
}

/** Single-query read of all groups plus any workspace execution seats (O(1) SQL statements). */
export function readBotGroupsWithWorkspaceSeats(conn: OrchestrationDbConnection): {
  groups: (BotGroup | LegacyBotGroup)[]
  seatsByGroup: Map<string, GroupPermissionSeatRow[]>
} {
  const seatsByGroup = new Map<string, GroupPermissionSeatRow[]>()
  let rows: Record<string, unknown>[]
  try {
    rows = conn.db
      .prepare(
        `SELECT g.id, g.record,
          (SELECT json_group_array(json_array(s.room_id, s.bot_id, s.member, s.session_id))
           FROM bot_group_workspace_sessions s WHERE s.group_id = g.id) AS seats
         FROM bot_groups g ORDER BY g.rowid`
      )
      .all()
  } catch {
    return { groups: readRecords(conn, true), seatsByGroup }
  }
  const groups: (BotGroup | LegacyBotGroup)[] = []
  for (const row of rows) {
    const record = parseRecord(row.record)
    const group =
      BotGroupSchema.safeParse(record).data ?? LegacyBotGroupSchema.safeParse(record).data
    if (group && group.id === row.id) {
      groups.push(group)
      const parsedSeats = typeof row.seats === 'string' ? parseRecord(row.seats) : null
      if (Array.isArray(parsedSeats) && parsedSeats.length > 0) {
        seatsByGroup.set(
          group.id,
          parsedSeats
            .filter(
              (entry): entry is [string, string, string, string] =>
                Array.isArray(entry) && entry.length === 4
            )
            .map(([roomId, botId, member, sessionId]) => ({
              roomId: String(roomId),
              botId: String(botId),
              member: String(member),
              sessionId: String(sessionId)
            }))
        )
      }
    } else {
      throw new Error('Could not verify all group home folders.')
    }
  }
  return { groups, seatsByGroup }
}

// A damaged revision or roster does not obscure an otherwise verifiable home.
export function botGroupOwnsFolder(this: OrchestrationDbConnection, folderId: string): boolean {
  const home = BotGroupSchema.pick({ folderWorkspaceId: true })
  const ownership = LegacyBotGroupSchema.pick({ id: true, anchorSessionId: true })
    .partial({ anchorSessionId: true })
    .extend({
      folderWorkspaceId: home.shape.folderWorkspaceId.optional(),
      reservedHome: home.optional()
    })
  const rows = this.db.prepare('SELECT id, record FROM bot_groups').all()
  return rows.some((row) => {
    const room = ownership.safeParse(parseRecord(row.record)).data
    if (!room || room.id !== row.id || (!room.folderWorkspaceId && !room.anchorSessionId)) {
      throw new Error('Could not verify all group home folders.')
    }
    return room.folderWorkspaceId === folderId || room.reservedHome?.folderWorkspaceId === folderId
  })
}
