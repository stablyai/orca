import { notifyLocalBotOwnershipGone } from '../persistence/window-ownership-item-gone'
import type { Bot } from '../../shared/bot-types'
import type { BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import type { BotControllerDependencies } from './bot-controller'
import {
  findBotDeleteWorkspace,
  persistBotStore,
  requireBotStore,
  requireStoredBot
} from './bot-controller-store'
import { assertBotOwnsHome, botHomeFolder } from './bot-home'
import { suspendBotOwnSkillsSync } from './bot-own-skills-suspend'
import { assertBotNotProtected } from './bot-protection'

/** Cleanup a caller needs before the bot goes; it must not call back into the controller's queue. */
export type BotBeforeDelete = (bot: Bot) => Promise<void>

/** The delete itself, for the controller to run in its queue. */
export async function deleteStoredBot(
  deps: BotControllerDependencies,
  { botId, deleteFolder }: BotDeleteParams,
  includePending: boolean,
  forgetAvatarUpload: (botId: string) => void,
  beforeDelete?: BotBeforeDelete
): Promise<{ deleted: boolean }> {
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId, includePending)
  assertBotNotProtected(bot)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, folderPath, botId)
  }
  await beforeDelete?.(bot)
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
  forgetAvatarUpload(bot.id)
  await persistBotStore(store)
  notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}
