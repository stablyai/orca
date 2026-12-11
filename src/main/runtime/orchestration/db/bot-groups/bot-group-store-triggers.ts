export const BOT_GROUP_KEPT_FIELDS = [
  ['bot_groups', 'remoteMembers'],
  ['bot_groups', 'placementRevision'],
  ['bot_groups', 'autoRouting'],
  ['bot_group_messages', 'images'],
  ['bot_group_messages', 'remoteAsks'],
  ['bot_group_messages', 'mailFollowUp'],
  ['bot_group_messages', 'displayPlacement'],
  ['bot_group_messages', 'ownerInput'],
  ['bot_group_messages', 'topicTakeover'],
  ['bot_group_messages', 'reportOperationId'],
  ['bot_group_messages', 'routing']
] as const

export function keepBotGroupFieldTrigger(table: string, field: string): string {
  const path = `'$.${field}'`
  const scope = field === 'mailFollowUp' ? "substr(NEW.id, 1, 5) = 'mail:' AND " : ''
  return `CREATE TRIGGER IF NOT EXISTS ${table}_keep_${field} AFTER UPDATE OF record ON ${table}
    WHEN ${scope}json_type(NEW.record, ${path}) IS NULL AND json_type(OLD.record, ${path}) IS NOT NULL
    BEGIN
      UPDATE ${table} SET record = json_set(record, ${path}, OLD.record -> ${path}) WHERE rowid = NEW.rowid;
    END;`
}
