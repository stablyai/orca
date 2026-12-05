// The Bots list's facts kept beside each group's record: its place, its pin and its newest post.
import { BotGroupLatestSchema } from '../../../../../shared/bots/bot-group-schema'
import type { BotGroup, BotGroupLatest } from '../../../../../shared/bots/bot-group'
import type { OrchestrationDbConnection } from '../orchestration-db'

export type BotGroupLatestOrder = { post: number } | { after: number; reply: number; tie?: number }

/** The pin's column, added to a table an older build made. Additive: older builds name their
 *  columns, so they read and write past it. */
export function ensureBotGroupPinnedColumn(conn: OrchestrationDbConnection): void {
  if (
    !conn.db
      .prepare("SELECT 1 FROM pragma_table_info('bot_group_sidebar') WHERE name = 'pinned_at'")
      .get()
  ) {
    conn.db.exec('ALTER TABLE bot_group_sidebar ADD COLUMN pinned_at INTEGER')
  }
}

function isBotGroupSidebarRow(
  row: unknown
): row is { group_id: unknown; sidebar_order: unknown; pinned_at: unknown; latest: unknown } {
  return (
    typeof row === 'object' &&
    row !== null &&
    'group_id' in row &&
    'sidebar_order' in row &&
    'pinned_at' in row &&
    'latest' in row
  )
}

/** Each group with its saved place, pin and newest post; the row alone says the pin, so one a record
 *  carried back from a listing never outlives an Unpin. */
export function withBotGroupSidebarRows(
  conn: OrchestrationDbConnection,
  groups: readonly BotGroup[]
): BotGroup[] {
  const rows = new Map<string, { sidebar_order: unknown; pinned_at: unknown; latest: unknown }>()
  for (const row of conn.db
    .prepare('SELECT group_id, sidebar_order, pinned_at, latest FROM bot_group_sidebar')
    .all()) {
    if (isBotGroupSidebarRow(row)) {
      rows.set(String(row.group_id), row)
    }
  }
  return groups.map(({ pinnedAt: _fromRecord, ...group }) => {
    const row = rows.get(group.id)
    const latest = row?.latest
      ? BotGroupLatestSchema.safeParse(JSON.parse(String(row.latest)))
      : null
    return {
      ...group,
      ...(typeof row?.sidebar_order === 'number' ? { sidebarOrder: row.sidebar_order } : {}),
      ...(typeof row?.pinned_at === 'number' ? { pinnedAt: row.pinned_at } : {}),
      ...(latest?.success ? { latest: latest.data } : {})
    }
  })
}

export function setBotGroupSidebarOrder(
  this: OrchestrationDbConnection,
  groupId: string,
  sidebarOrder: number
): void {
  this.db
    .prepare(
      'INSERT INTO bot_group_sidebar(group_id, sidebar_order) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET sidebar_order = excluded.sidebar_order'
    )
    .run(groupId, sidebarOrder)
}

/** null unpins the group. */
export function setBotGroupPinnedAt(
  this: OrchestrationDbConnection,
  groupId: string,
  pinnedAt: number | null
): void {
  this.db
    .prepare(
      'INSERT INTO bot_group_sidebar(group_id, pinned_at) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET pinned_at = excluded.pinned_at'
    )
    .run(groupId, pinnedAt)
}

export function setBotGroupLatest(
  this: OrchestrationDbConnection,
  groupId: string,
  latest: BotGroupLatest,
  order: BotGroupLatestOrder
): boolean {
  const text = latest.text.replace(/\s+/g, ' ').trim().slice(0, 500)
  const sequence = 'post' in order ? order.post : order.after
  const tie = 'post' in order ? -1 : order.reply
  const replyTie = 'post' in order ? undefined : order.tie
  const result = this.db
    .prepare(
      `INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest
       WHERE latest IS NULL
         OR coalesce(json_extract(latest, '$.sequence'), -1) < json_extract(excluded.latest, '$.sequence')
         OR (coalesce(json_extract(latest, '$.sequence'), -1) = json_extract(excluded.latest, '$.sequence')
             AND (coalesce(json_extract(latest, '$.tie'), -1), coalesce(json_extract(latest, '$.replyTie'), 0))
              < (json_extract(excluded.latest, '$.tie'), coalesce(json_extract(excluded.latest, '$.replyTie'), 0)))`
    )
    .run(groupId, JSON.stringify({ ...latest, text, sequence, tie, replyTie }))
  return Number(result.changes) > 0
}
