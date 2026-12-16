import { BotGroupLatestSchema } from '../../../../../shared/bots/bot-group-schema'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type { OrchestrationDbConnection } from '../orchestration-db'

export const BOT_GROUP_ROOM_LATEST_BACKFILL_SQL = `INSERT OR IGNORE INTO bot_group_room_latest(group_id, room_id, at)
SELECT
  group_id,
  coalesce(json_extract(record, '$.threadId'), '') AS room_id,
  max(CAST(json_extract(record, '$.createdAt') AS INTEGER)) AS at
FROM bot_group_messages
WHERE json_valid(record) AND json_type(record, '$.createdAt') IN ('integer', 'real')
GROUP BY group_id, coalesce(json_extract(record, '$.threadId'), '')`

/** Creates `bot_group_room_latest` and backfills it once when newly added to an existing store. */
export function ensureBotGroupRoomLatestTable({ db }: OrchestrationDbConnection): void {
  db.exec('SAVEPOINT bot_group_room_latest_init')
  try {
    const existed =
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_group_room_latest'"
        )
        .get() !== undefined
    db.exec(
      `CREATE TABLE IF NOT EXISTS bot_group_room_latest (
        group_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (group_id, room_id)
      );`
    )
    if (!existed) {
      db.exec(BOT_GROUP_ROOM_LATEST_BACKFILL_SQL)
    }
    db.exec('RELEASE bot_group_room_latest_init')
  } catch (error) {
    db.exec('ROLLBACK TO bot_group_room_latest_init')
    db.exec('RELEASE bot_group_room_latest_init')
    throw error
  }
}

function isBotGroupSidebarRow(
  row: unknown
): row is { group_id: unknown; sidebar_order: unknown; latest: unknown } {
  return (
    typeof row === 'object' &&
    row !== null &&
    'group_id' in row &&
    'sidebar_order' in row &&
    'latest' in row
  )
}

function isBotGroupRoomLatestRow(
  row: unknown
): row is { group_id: unknown; room_id: unknown; at: unknown } {
  return (
    typeof row === 'object' && row !== null && 'group_id' in row && 'room_id' in row && 'at' in row
  )
}

export function attachBotGroupListingFields(
  conn: OrchestrationDbConnection,
  groups: BotGroup[]
): BotGroup[] {
  const sidebarRows = new Map<string, { sidebar_order: unknown; latest: unknown }>()
  for (const row of conn.db
    .prepare('SELECT group_id, sidebar_order, latest FROM bot_group_sidebar')
    .all()) {
    if (isBotGroupSidebarRow(row)) {
      sidebarRows.set(String(row.group_id), row)
    }
  }
  const roomLatestEntries = new Map<string, [string, number][]>()
  for (const row of conn.db
    .prepare('SELECT group_id, room_id, at FROM bot_group_room_latest')
    .all()) {
    if (isBotGroupRoomLatestRow(row) && typeof row.at === 'number' && Number.isFinite(row.at)) {
      const groupId = String(row.group_id)
      let entries = roomLatestEntries.get(groupId)
      if (!entries) {
        entries = []
        roomLatestEntries.set(groupId, entries)
      }
      entries.push([String(row.room_id), row.at])
    }
  }
  return groups.map((group) => {
    const row = sidebarRows.get(group.id)
    const latest = row?.latest
      ? BotGroupLatestSchema.safeParse(JSON.parse(String(row.latest)))
      : null
    const entries = roomLatestEntries.get(group.id)
    return {
      ...group,
      ...(typeof row?.sidebar_order === 'number' ? { sidebarOrder: row.sidebar_order } : {}),
      ...(latest?.success ? { latest: latest.data } : {}),
      ...(entries ? { roomLatestAt: Object.fromEntries(entries) } : {})
    }
  })
}

export function setBotGroupRoomLatest(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  at: number
): boolean {
  const result = this.db
    .prepare(
      `INSERT INTO bot_group_room_latest(group_id, room_id, at) VALUES (?, ?, ?)
       ON CONFLICT(group_id, room_id) DO UPDATE SET at = max(bot_group_room_latest.at, excluded.at)
       WHERE excluded.at > bot_group_room_latest.at`
    )
    .run(groupId, threadId ?? '', at)
  return Number(result.changes) > 0
}
