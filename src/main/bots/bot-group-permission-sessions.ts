import { botGroupRoomMembers, type BotGroup } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BotGroupPermissionLookup = {
  readonly readable: boolean
  readonly byBotId: ReadonlyMap<string, readonly string[]>
}

function collectBotGroupMemberSessions(groups: readonly BotGroup[]): Map<string, string[]> {
  const byBotId = new Map<string, string[]>()
  for (const group of groups) {
    for (const { botId, sessionId } of botGroupRoomMembers(group).flat()) {
      const sessionIds = byBotId.get(botId)
      if (sessionIds) {
        sessionIds.push(sessionId)
      } else {
        byBotId.set(botId, [sessionId])
      }
    }
  }
  return byBotId
}

/** Active group member session IDs per bot, read only from an orchestration database that already
 *  exists, so it never creates the database or a group runtime. */
export function readBotGroupPermissionSessions(
  runtime: Pick<OrcaRuntimeService, 'getExistingOrchestrationDbForReceipts'>
): BotGroupPermissionLookup {
  try {
    const db = runtime.getExistingOrchestrationDbForReceipts()
    if (!db) {
      return { readable: false, byBotId: new Map() }
    }
    if (db.botGroupStorageState() !== 'populated') {
      return { readable: true, byBotId: new Map() }
    }
    const all = db.listBotGroups(true)
    const hasLegacy = db.listLegacyBotGroups().length > 0
    return { readable: !hasLegacy, byBotId: collectBotGroupMemberSessions(all) }
  } catch (error: unknown) {
    console.warn('[bots] could not read group member sessions for permission sync', error)
    return { readable: false, byBotId: new Map() }
  }
}
