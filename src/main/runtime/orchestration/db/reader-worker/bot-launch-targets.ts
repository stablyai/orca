import { botGroupRoomMembers } from '#shared/bots/groups/bot-group'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { botGroupStorageState } from '../bot-groups/bot-group-peer-mail-db'
import { readRecords } from '../bot-groups/bot-group-records-db'

export function readBotLaunchTargets(
  { db }: OrchestrationDbConnection,
  {
    botId,
    roots,
    automationIds
  }: {
    botId: string
    roots: readonly string[]
    automationIds: readonly string[]
  }
) {
  const excluded = new Set<string>()
  if (roots.length) {
    const rows = db
      .prepare(`SELECT assignee_orca_session_id AS root FROM dispatch_contexts
        WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?1))
      UNION SELECT session_id AS root FROM bot_conversation_acts_for
        WHERE session_id IN (SELECT value FROM json_each(?1))
          AND automation_id IN (SELECT value FROM json_each(?2))`)
      .all(JSON.stringify(roots), JSON.stringify(automationIds))
    for (const { root } of rows) {
      if (typeof root === 'string') {
        excluded.add(root)
      }
    }
  }
  const seats: string[] = []
  if (botGroupStorageState(db) === 'populated') {
    for (const group of readRecords(db, true)) {
      if ('folderWorkspaceId' in group) {
        for (const member of botGroupRoomMembers(group).flat()) {
          if (member.botId === botId) {
            seats.push(member.sessionId)
          }
        }
      }
    }
  }
  return { excluded, seats }
}
