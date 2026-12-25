import { botGroupRoomMembers } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotGroupsWithWorkspaceSeats } from '../runtime/orchestration/db/bot-groups/bot-group-records-db'

export type BotGroupPermissionLookup = {
  readonly readable: boolean
  readonly byBotId: ReadonlyMap<string, readonly string[]>
}

/** Active group member session IDs per bot, read only from an orchestration database that already
 *  exists, so it never creates the database or a group runtime. */
export function readBotGroupPermissionSessions(
  runtime: Pick<OrcaRuntimeService, 'getExistingOrchestrationDbForReceipts'>
): BotGroupPermissionLookup {
  try {
    const db = runtime.getExistingOrchestrationDbForReceipts?.()
    if (!db) {
      return { readable: false, byBotId: new Map() }
    }
    if (db.botGroupStorageState() !== 'populated') {
      return { readable: true, byBotId: new Map() }
    }
    const byBotId = new Map<string, string[]>()
    let readable = true
    const { groups, seatsByGroup } = readBotGroupsWithWorkspaceSeats(db)
    for (const group of groups) {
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
      for (const row of seatsByGroup.get(group.id) ?? []) {
        const room =
          row.roomId === group.id
            ? group
            : group.threads?.find((thread) => thread.id === row.roomId)
        if (room?.members.some((m) => m.botId === row.botId && m.sessionId === row.member)) {
          byBotId.get(row.botId)?.push(row.sessionId)
        }
      }
    }
    return { readable, byBotId }
  } catch (error: unknown) {
    console.warn('[bots] could not read group member sessions', error)
    return { readable: false, byBotId: new Map() }
  }
}
