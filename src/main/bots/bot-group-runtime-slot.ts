import { botGroupRoomMembers } from '../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupRuntime } from './bot-group-runtime'

const runtimes = new WeakMap<OrcaRuntimeService, BotGroupRuntime>()
let botGroupRuntimeFactory: ((runtime: OrcaRuntimeService) => BotGroupRuntime) | null = null

export function registerBotGroupRuntimeFactory(
  factory: (runtime: OrcaRuntimeService) => BotGroupRuntime
): void {
  botGroupRuntimeFactory = factory
}

export function getLoadedBotGroupRuntime(runtime: OrcaRuntimeService): BotGroupRuntime | undefined {
  return runtimes.get(runtime)
}

export function setLoadedBotGroupRuntime(
  runtime: OrcaRuntimeService,
  groups: BotGroupRuntime
): void {
  runtimes.set(runtime, groups)
}

/** Returns the runtime's loaded bot groups, instantiating them once bot-group-runtime has loaded. */
export function getOrCreateLoadedBotGroupRuntime(
  runtime: OrcaRuntimeService
): BotGroupRuntime | undefined {
  return runtimes.get(runtime) ?? botGroupRuntimeFactory?.(runtime)
}

/** Cached home folder ids of loaded bot groups without lazily opening SQLite or loading bot-group-runtime. */
export function loadedBotGroupHomeFolderIds(runtime: OrcaRuntimeService): readonly string[] {
  return runtimes.get(runtime)?.homeFolderIds() ?? []
}

/** The bot acting in the group home `workspaceKey`: the member whose chat the session is,
 *  else the room's reply bot, else its first member. */
export function groupHomeMemberBot(
  runtime: OrcaRuntimeService,
  workspaceKey: string,
  sessionId: string | undefined
): { botId: string; folderWorkspaceId: string } | undefined {
  const groups = runtimes.get(runtime)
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
