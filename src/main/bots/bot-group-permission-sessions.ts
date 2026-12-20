// Lazy-safe lookup of active bot group member sessions for permission sync.
import { botGroupRoomMembers, isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botGroupRuntimes, discoverStoredBotGroups } from './bot-group-runtime-registry'

export type BotGroupPermissionLookup = {
  readonly readable: boolean
  readonly byBotId: ReadonlyMap<string, readonly string[]>
}

type GroupPermissionRuntime = {
  readonly getExistingOrchestrationDbForReceipts?: OrcaRuntimeService['getExistingOrchestrationDbForReceipts']
  readonly groupMemberSessionsByBot?: () =>
    | ReadonlyMap<string, readonly string[]>
    | Promise<ReadonlyMap<string, readonly string[]>>
}

/** Collect active group member session IDs per bot without creating a group runtime or opening SQLite. */
export async function readBotGroupPermissionSessions(
  runtime: GroupPermissionRuntime
): Promise<BotGroupPermissionLookup> {
  if (runtime.groupMemberSessionsByBot) {
    return { readable: true, byBotId: await runtime.groupMemberSessionsByBot() }
  }
  if (typeof runtime.getExistingOrchestrationDbForReceipts !== 'function') {
    return { readable: true, byBotId: new Map() }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only OrcaRuntimeService implements getExistingOrchestrationDbForReceipts on HomePermissionRuntime.
  const orcaRuntime = runtime as OrcaRuntimeService
  let groups = botGroupRuntimes.get(orcaRuntime) ?? null
  if (!groups) {
    const db = orcaRuntime.getExistingOrchestrationDbForReceipts()
    if (!db) {
      return { readable: false, byBotId: new Map() }
    }
    if (db.botGroupStorageState() !== 'populated') {
      return { readable: true, byBotId: new Map() }
    }
    try {
      groups = await discoverStoredBotGroups(orcaRuntime, true)
    } catch (error: unknown) {
      console.warn('[bots] could not load stored group member sessions for permission sync', error)
      return { readable: false, byBotId: new Map() }
    }
    if (!groups) {
      return { readable: false, byBotId: new Map() }
    }
  }
  try {
    const all = groups.store.list({ strict: true })
    const hasLegacy = groups.store.legacy().length > 0
    const sets = new Map<string, Set<string>>()
    for (const group of all) {
      for (const { botId, sessionId } of botGroupRoomMembers(group).flat()) {
        let bucket = sets.get(botId)
        if (!bucket) {
          bucket = new Set()
          sets.set(botId, bucket)
        }
        bucket.add(sessionId)
      }
    }
    const byBotId = new Map<string, readonly string[]>()
    for (const [botId, sessionIds] of sets) {
      byBotId.set(botId, [...sessionIds])
    }
    return { readable: !hasLegacy, byBotId }
  } catch (error: unknown) {
    console.warn('[bots] could not read group member sessions for permission sync', error)
    return { readable: false, byBotId: new Map() }
  }
}

export function loadedBotGroupMemberBotId(
  runtime: OrcaRuntimeService,
  sessionId: string
): string | undefined {
  if (!isBotGroupMemberSession(sessionId)) {
    return undefined
  }
  return botGroupRuntimes.get(runtime)?.store.memberOf(sessionId)?.member.botId
}
