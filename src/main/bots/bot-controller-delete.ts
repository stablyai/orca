import type { BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import { notifyLocalBotOwnershipGone } from '../persistence/window-ownership-item-gone'
import type { BotControllerDependencies } from './bot-controller'
import {
  findBotDeleteWorkspace,
  persistBotStore,
  requireBotStore,
  requireStoredBot
} from './bot-controller-store'
import { suspendBotOwnSkillsSync } from './bot-own-skills-suspend'
import { assertBotOwnsHome, botHomeFolder } from './bot-home'

export async function deleteStoredBot(
  deps: BotControllerDependencies,
  params: BotDeleteParams,
  includePending: boolean
): Promise<{ deleted: boolean }> {
  const { botId, deleteFolder } = params

  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId, includePending)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, folderPath, botId)
  }
  const finishRemoval = await deps.prepareConnectorRemoval?.(bot)
  // First, so none starts a run in a workspace being torn down; a failure leaves the bot to retry.
  await deps.deleteBotAutomations(botId)
  // Before its workspace goes, so its group turns freeze and a room it anchored moves.
  await deps.leaveBotGroups?.(botId)
  // Missing after a by-hand removal or an earlier failed delete; either way, go on.
  const workspace = findBotDeleteWorkspace(store, bot, folderPath, includePending)
  if (workspace) {
    // Stops the workspace's processes, which could otherwise hold the folder open.
    await deps.deleteFolderWorkspace(workspace.id)
  }
  await suspendBotOwnSkillsSync(botId, folderPath, async () => {
    if (deleteFolder) {
      // Before the record goes, so a failed removal can be retried.
      await deps.filesystem.removeTree(folderPath)
    }
    store.removeBot(bot)
  })
  try {
    await persistBotStore(store)
  } catch (error) {
    // Recovery must not see a missing bot until the catalog write has committed.
    store.saveBot(bot)
    throw error
  }
  notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
  // The durable removal intent lets startup finish an interrupted credential write.
  // Never hold session cleanup or worker stops behind connector storage.
  void finishRemoval?.().catch(() => console.warn('[bots] connector removal pending'))
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}
