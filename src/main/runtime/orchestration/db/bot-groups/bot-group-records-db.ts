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
  const groups: (BotGroup | LegacyBotGroup)[] = []
  for (const row of conn.db.prepare('SELECT id, record FROM bot_groups ORDER BY rowid').all()) {
    // Only rule out impossible matches. An escape can encode any character of the session ID.
    if (
      !strict &&
      possibleSessionId !== undefined &&
      typeof row.record === 'string' &&
      !row.record.includes(possibleSessionId) &&
      !row.record.includes('\\')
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
