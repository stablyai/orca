import type { Bot } from '../../../../../shared/bot-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** Resolves the bot claimed by a bot window on its exact execution host. */
export function findBotForWindowClaim(
  bots: readonly Bot[],
  claim: BotWindowClaim | null
): Bot | null {
  if (!claim) {
    return null
  }
  return (
    bots.find((entry) => entry.id === claim.botId && entry.hostId === claim.hostId) ??
    bots.find(
      (entry) =>
        entry.hostId === claim.hostId &&
        folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey
    ) ??
    null
  )
}

/** Resolves a bot's home folder workspace strictly on the bot's own execution host. */
export function findBotHomeForHost(
  homes: readonly FolderWorkspace[],
  bot: Bot | null
): FolderWorkspace | null {
  if (!bot) {
    return null
  }
  return (
    homes.find(
      (folder) =>
        folder.id === bot.folderWorkspaceId && getRepoExecutionHostId(folder) === bot.hostId
    ) ?? null
  )
}
