import { botGroupRoomMembers } from '#shared/bots/groups/bot-group'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

export type BotGroupPermissionLookup = {
  readonly readable: boolean
  readonly byBotId: ReadonlyMap<string, readonly string[]>
}

/** Active group member session IDs per bot, read only from an orchestration database that already
 *  exists, so it never creates the database or a group runtime. */
export function readBotGroupPermissionSessions(runtime: {
  parts: { orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDbForReceipts'> }
}): BotGroupPermissionLookup {
  try {
    const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
    if (!db) {
      return { readable: false, byBotId: new Map() }
    }
    if (db.botGroups.botGroupStorageState() !== 'populated') {
      return { readable: true, byBotId: new Map() }
    }
    const byBotId = new Map<string, string[]>()
    let readable = true
    for (const group of db.botGroups.records.readBotGroupsIncludingLegacy()) {
      if (!('folderWorkspaceId' in group)) {
        readable = false
        continue
      }
      for (const { botId, sessionId } of botGroupRoomMembers(group).flat()) {
        const sessionIds = byBotId.get(botId)
        if (sessionIds) {
          sessionIds.push(sessionId)
        } else {
          byBotId.set(botId, [sessionId])
        }
      }
    }
    return { readable, byBotId }
  } catch (error: unknown) {
    console.warn('[bots] could not read group member sessions', error)
    return { readable: false, byBotId: new Map() }
  }
}
