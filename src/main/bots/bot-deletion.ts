import type { Bot } from '../../shared/bot-types'
import type { BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import type { BotControllerDependencies } from './bot-controller'
import { requireBotStore, requireStoredBot, persistBotStore } from './bot-controller-store'
import { assertBotHomePathNotMoving } from './bot-home-move-journal'
import { assertBotOwnsHome, botHomeFolder } from './bot-home'

export async function deleteStoredBot(
  deps: BotControllerDependencies,
  { botId, deleteFolder }: BotDeleteParams,
  includePending = false,
  beforeDelete?: (bot: Bot) => Promise<void>
): Promise<{ deleted: boolean }> {
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId, includePending)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  await assertBotHomePathNotMoving(folderPath)
  await beforeDelete?.(bot)
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, folderPath, botId)
  }
  // First, so none starts a run in a workspace being torn down; a failure leaves the bot to retry.
  await deps.deleteBotAutomations(botId)
  // Before its workspace goes, so its group turns freeze and a room it anchored moves.
  await deps.leaveBotGroups?.(botId)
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
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}
