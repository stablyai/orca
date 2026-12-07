// Tearing down one stored bot: everything it owns goes before its record, so any failure leaves the bot
// listed and the delete can be retried. Its variables go last, once nothing can bring it back.
import type { Bot } from '../../shared/bot-types'
import type { BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import { type BotStore, persistBotStore } from './bot-controller-store'
import { forgetBotEnv } from './bot-env-store'
import { assertBotOwnsHome, type BotHomeFilesystem, botHomeFolder } from './bot-home'

export type BotDeletionDependencies = {
  botsRoot: () => string
  filesystem: BotHomeFilesystem
  deleteBotAutomations: (botId: string) => Promise<void>
  leaveBotGroups?: (botId: string) => Promise<void>
  deleteFolderWorkspace: (folderWorkspaceId: string) => Promise<unknown>
  forgetBot?: (botId: string) => Promise<void>
  notifyBotsWritten: (catalogChanged: boolean) => void
}

export async function deleteStoredBot(
  deps: BotDeletionDependencies,
  store: BotStore,
  bot: Bot,
  deleteFolder: BotDeleteParams['deleteFolder'],
  includePending: boolean
): Promise<{ deleted: boolean }> {
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, folderPath, bot.id)
  }
  // First, so none starts a run in a workspace being torn down; a failure leaves the bot to retry.
  await deps.deleteBotAutomations(bot.id)
  // Before its workspace goes, so its group turns freeze and a room it anchored moves.
  await deps.leaveBotGroups?.(bot.id)
  // Missing after a by-hand removal or an earlier failed delete; either way, go on.
  const workspaces = store.getFolderWorkspaces()
  const workspace =
    workspaces.find((entry) => entry.id === bot.folderWorkspaceId) ??
    (includePending && bot.folderWorkspaceId === bot.id
      ? workspaces.find((entry) => !entry.connectionId && entry.folderPath === folderPath)
      : undefined)
  if (workspace) {
    // Stops the workspace's processes, which could otherwise hold the folder open.
    await deps.deleteFolderWorkspace(workspace.id)
  }
  if (deleteFolder) {
    // Before the record goes, so a failed removal can be retried.
    await deps.filesystem.removeTree(folderPath)
  }
  store.removeBot(bot)
  await persistBotStore(store)
  // Only once the bot is gone for good, so a failed delete keeps them; a file left behind is bound to
  // this bot's id, so a later bot in the same home never opens it.
  await forgetBotEnv(folderPath).catch((error: unknown) => {
    console.warn("[bots] a deleted bot's environment variables could not be removed", bot.id, error)
  })
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}
