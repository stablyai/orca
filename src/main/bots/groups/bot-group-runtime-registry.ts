import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import {
  loadBotSubsystems,
  loadedBotSubsystems
} from '../../runtime/construction/bot-subsystems-slot'
import { botWorkAllowed } from '../../runtime/construction/bot-work-allowed'
import type { RuntimeKey } from '../../runtime/construction/runtime-key'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotGroupRuntime } from './bot-group-runtime'

export const botGroupRuntimes = new WeakMap<RuntimeKey, BotGroupRuntime>()

export const heldGroupMail = new WeakMap<OrchestrationDb, Map<string, Set<string>>>()

export function holdUnverifiedGroupMail(
  runtime: OrcaRuntimeService,
  sessionId: string,
  mailbox?: string
): OrchestrationDb | null {
  try {
    const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
    if (db) {
      const held = heldGroupMail.get(db) ?? new Map<string, Set<string>>()
      const handles = held.get(sessionId) ?? new Set<string>()
      if (mailbox) {
        handles.add(mailbox)
      }
      held.set(sessionId, handles)
      heldGroupMail.set(db, held)
    }
    return db
  } catch (error) {
    console.warn('[bot-groups] could not track held mail', error)
    return null
  }
}

/** A member session requires a readable record proving it still belongs to a room. */
export function loadedBotGroups(
  runtime: OrcaRuntimeService,
  memberSessionId?: string
): BotGroupRuntime | null {
  try {
    const groups = loadedBotSubsystems()?.runtimeBotGroups(runtime) ?? botGroupRuntimes.get(runtime)
    return memberSessionId && !groups?.store.memberOf(memberSessionId) ? null : (groups ?? null)
  } catch (error) {
    console.warn('[bot-groups] could not read room storage', error)
    return null
  }
}

/** Discovery failures must reach the sidebar so it retains the host's last good list. */
export async function discoverStoredBotGroups(
  runtime: OrcaRuntimeService,
  startup = false
): Promise<BotGroupRuntime | null> {
  const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  if (!db) {
    return null
  }
  const state = db.botGroups.botGroupStorageState()
  if (startup && state !== 'absent') {
    retireOrphanRoomMail(runtime, db)
  }
  if (state !== 'populated') {
    return null
  }
  const bots = loadedBotSubsystems() ?? (await loadBotSubsystems())
  if (
    isHostShuttingDown() ||
    db.isClosed ||
    runtime.parts.orchestration.getExistingOrchestrationDbForReceipts() !== db
  ) {
    throw new Error('Room storage is no longer available.')
  }
  return bots.runtimeBotGroups(runtime)
}

export function retireOrphanRoomMail(runtime: OrcaRuntimeService, db: OrchestrationDb): void {
  const retire = () => {
    if (
      db.isClosed ||
      runtime.parts.orchestration.getExistingOrchestrationDbForReceipts() !== db ||
      !allowed()
    ) {
      return
    }
    try {
      for (const id of db.botGroups.mail.listBotGroupIdsWithUnreadRoomMail()) {
        db.botGroups.retireDeletedBotGroupMail(db, id)
      }
    } catch (error) {
      console.warn('[bot-groups] could not retire deleted room mail', error)
    }
  }
  const allowed = botWorkAllowed(runtime, retire)
  retire()
}

/** Startup tolerates unavailable storage and retires orphan mail even without rooms to load. */
export function loadStoredBotGroups(runtime: OrcaRuntimeService): Promise<BotGroupRuntime | null> {
  return discoverStoredBotGroups(runtime, true).catch((error: unknown) => {
    console.warn('[bot-groups] could not discover stored rooms', error)
    return null
  })
}

/** A group member session with its room's runtime, loading the bot subsystems; null for any other. */
export async function loadGroupMember(
  runtime: OrcaRuntimeService,
  sessionId: string | null | undefined
): Promise<{ groups: BotGroupRuntime; sessionId: string } | null> {
  return isBotGroupMemberSession(sessionId)
    ? { groups: (await loadBotSubsystems()).runtimeBotGroups(runtime), sessionId }
    : null
}

/** Cached home folder ids of loaded bot groups without lazily opening SQLite on alert paths. */
export function loadedBotGroupHomeFolderIds(runtime: RuntimeKey): readonly string[] {
  return botGroupRuntimes.get(runtime)?.homeFolderIds() ?? []
}

/** A loaded group member session's bot, without loading group storage. */
export function loadedBotGroupMemberBotId(
  runtime: RuntimeKey,
  sessionId: string
): string | undefined {
  return isBotGroupMemberSession(sessionId)
    ? botGroupRuntimes.get(runtime)?.store.memberOf(sessionId)?.member.botId
    : undefined
}

/** Loaded bot-group runtime keyed by `RuntimeKey` (`host.key`), without touching `host.service`. */
export function loadedBotGroupsForRuntime(
  runtime: RuntimeKey,
  memberSessionId?: string
): BotGroupRuntime | null {
  try {
    const groups = botGroupRuntimes.get(runtime)
    return memberSessionId && !groups?.store.memberOf(memberSessionId) ? null : (groups ?? null)
  } catch (error) {
    console.warn('[bot-groups] could not read room storage', error)
    return null
  }
}

/** The bot acting in the group home `workspaceKey`: the member whose chat the session is,
 *  else the room's reply bot, else its first member. */
export function groupHomeMemberBot(
  runtime: RuntimeKey,
  workspaceKey: string,
  sessionId: string | undefined
): { botId: string; folderWorkspaceId: string } | undefined {
  return botGroupRuntimes.get(runtime)?.homeMemberBot(workspaceKey, sessionId)
}
