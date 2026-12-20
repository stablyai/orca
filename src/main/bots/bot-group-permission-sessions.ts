// Lazy-safe lookup of active bot group member sessions for permission sync.
import {
  botGroupRoomMembers,
  isBotGroupMemberSession,
  type BotGroup
} from '../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botGroupRuntimes } from './bot-group-runtime-registry'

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

function collectBotGroupMemberSessions(
  groups: readonly BotGroup[]
): Map<string, readonly string[]> {
  const sets = new Map<string, Set<string>>()
  for (const group of groups) {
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
  return byBotId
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
  try {
    const loaded = botGroupRuntimes.get(orcaRuntime)
    if (loaded) {
      const all = loaded.store.list({ strict: true })
      const hasLegacy = loaded.store.legacy().length > 0
      return { readable: !hasLegacy, byBotId: collectBotGroupMemberSessions(all) }
    }
    const db = orcaRuntime.getExistingOrchestrationDbForReceipts()
    if (!db) {
      return { readable: false, byBotId: new Map() }
    }
    if (db.botGroupStorageState() !== 'populated') {
      return { readable: true, byBotId: new Map() }
    }
    // Read existing rows directly so populated storage never constructs BotGroupRuntime.
    const all = db.listBotGroups(true)
    const hasLegacy = db.listLegacyBotGroups().length > 0
    return { readable: !hasLegacy, byBotId: collectBotGroupMemberSessions(all) }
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
