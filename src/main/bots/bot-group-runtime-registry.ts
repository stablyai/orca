// Readers of a runtime's bot groups that never make them, so they stay off the boot bundle.
import { botGroupRoomMembers, isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { loadBotSubsystems, loadedBotSubsystems } from '../runtime/construction/bot-subsystems-slot'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupRuntime } from './bot-group-runtime'

export const botGroupRuntimes = new WeakMap<OrcaRuntimeService, BotGroupRuntime>()

/** Null until the bot subsystems load; a profile with a group room loads them before its runtime. */
export function loadedBotGroups(runtime: OrcaRuntimeService): BotGroupRuntime | null {
  return botGroupRuntimes.get(runtime) ?? loadedBotSubsystems()?.runtimeBotGroups(runtime) ?? null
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
export function loadedBotGroupHomeFolderIds(runtime: OrcaRuntimeService): readonly string[] {
  return botGroupRuntimes.get(runtime)?.homeFolderIds() ?? []
}

/** The bot acting in the group home `workspaceKey`: the member whose chat the session is,
 *  else the room's reply bot, else its first member. */
export function groupHomeMemberBot(
  runtime: OrcaRuntimeService,
  workspaceKey: string,
  sessionId: string | undefined
): { botId: string; folderWorkspaceId: string } | undefined {
  const groups = botGroupRuntimes.get(runtime)
  if (!groups?.homeFolderIds().some((id) => folderWorkspaceKey(id) === workspaceKey)) {
    return undefined
  }
  const group = groups.store
    .list()
    .find((g) => folderWorkspaceKey(g.folderWorkspaceId) === workspaceKey)
  if (!group) {
    return undefined
  }
  const members = botGroupRoomMembers(group).flat()
  const botId =
    members.find((member) => member.sessionId === sessionId)?.botId ??
    (group.replyMode.kind === 'bot' ? group.replyMode.botId : undefined) ??
    members[0]?.botId
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  return bot ? { botId: bot.id, folderWorkspaceId: bot.folderWorkspaceId } : undefined
}
