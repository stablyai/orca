import type { Bot } from '../../shared/bot-types'
import type { BotControllerDependencies } from './bot-controller'
import { persistBotStore, type BotStore } from './bot-controller-store'

async function deleteBotHomeAndRecord(
  deps: BotControllerDependencies,
  store: BotStore,
  bot: Bot,
  folderPath: string,
  includePending: boolean,
  deleteFolder: boolean | undefined
): Promise<void> {
  const workspaces = store.getFolderWorkspaces()
  const workspace =
    workspaces.find((entry) => entry.id === bot.folderWorkspaceId) ??
    (includePending && bot.folderWorkspaceId === bot.id
      ? workspaces.find((entry) => !entry.connectionId && entry.folderPath === folderPath)
      : undefined)
  if (workspace) {
    await deps.deleteFolderWorkspace(workspace.id)
  }
  if (deleteFolder) {
    await deps.filesystem.removeTree(folderPath)
  }
  store.removeBot(bot)
  try {
    await persistBotStore(store)
  } catch (error) {
    store.saveBot(bot)
    await persistBotStore(store).catch(() => undefined)
    throw error
  }
}

export async function deleteStoredBot(
  deps: BotControllerDependencies,
  store: BotStore,
  bot: Bot,
  folderPath: string,
  includePending: boolean,
  deleteFolder: boolean | undefined
): Promise<{ deleted: true }> {
  await deps.deleteBotAutomations(bot.id)
  const finishLeavingGroups = await deps.leaveBotGroups?.(bot.id)
  let committed = false
  try {
    await deleteBotHomeAndRecord(deps, store, bot, folderPath, includePending, deleteFolder)
    committed = true
    await finishLeavingGroups?.(true)
    await deps.forgetBot?.(bot.id)
    deps.notifyBotsWritten(true)
    return { deleted: true }
  } catch (error) {
    if (!committed) {
      await finishLeavingGroups?.(false)
    }
    throw error
  }
}
