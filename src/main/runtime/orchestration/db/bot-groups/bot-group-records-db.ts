import type Database from '../../../../sqlite/sync-database'
import {
  BotGroupSchema,
  LegacyBotGroupSchema,
  type LegacyBotGroup,
  type BotGroup
} from '../../../../../shared/bots/groups/bot-group-schema'

export function parseRecord(record: unknown): unknown {
  try {
    return JSON.parse(String(record))
  } catch {
    return null
  }
}

export function readRecords(
  db: Database.Database,
  strict = false,
  possibleSessionId?: string
): (BotGroup | LegacyBotGroup)[] {
  // Only Unicode escapes can encode a letter, digit, underscore or hyphen in a JSON string.
  const simpleId = possibleSessionId !== undefined && /^[\w-]+$/.test(possibleSessionId)
  const groups: (BotGroup | LegacyBotGroup)[] = []
  for (const row of db.prepare('SELECT id, record FROM bot_groups ORDER BY rowid').all()) {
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
