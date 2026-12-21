import { botGroupRoomMembers } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BotGroupPermissionLookup = {
  readonly readable: boolean
  readonly byBotId: ReadonlyMap<string, readonly string[]>
}

/** Active group member session IDs per bot, read only from an orchestration database that already
 *  exists, so it never creates the database or a group runtime. */
export function readBotGroupPermissionSessions(
  runtime: Pick<OrcaRuntimeService, 'getExistingOrchestrationDbForReceipts'>,
  botIds: ReadonlySet<string>
): BotGroupPermissionLookup {
  try {
    const db = runtime.getExistingOrchestrationDbForReceipts()
    if (!db) {
      return { readable: false, byBotId: new Map() }
    }
    if (db.botGroupStorageState() !== 'populated') {
      return { readable: true, byBotId: new Map() }
    }
    const byBotId = new Map<string, string[]>()
    let readable = true
    for (const group of db.readBotGroupsIncludingLegacy()) {
      if (!('folderWorkspaceId' in group)) {
        readable = false
        continue
      }
      for (const members of botGroupRoomMembers(group)) {
        for (const { botId, sessionId } of members) {
          if (!botIds.has(botId)) {
            continue
          }
          const sessions = byBotId.get(botId)
          if (sessions) {
            sessions.push(sessionId)
          } else {
            byBotId.set(botId, [sessionId])
          }
        }
      }
    }
    return { readable, byBotId }
  } catch (error: unknown) {
    console.warn('[bots] could not read group member sessions for permission sync', error)
    return { readable: false, byBotId: new Map() }
  }
}
