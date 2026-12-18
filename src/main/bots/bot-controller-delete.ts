import type { Bot } from '../../shared/bot-types'
import { notifyLocalBotOwnershipGone } from '../persistence/window-ownership-item-gone'
import type { BotAvatarUploadGate } from './bot-avatar-revision'
import type { BotControllerDependencies } from './bot-controller'
import {
  type BotStore,
  findBotDeleteWorkspace,
  persistBotStore,
  requireBotStore,
  requireStoredBot
} from './bot-controller-store'
import { assertBotOwnsHome, botHomeFolder } from './bot-home'
import { suspendBotOwnSkillsSync } from './bot-own-skills-suspend'

export async function deleteBotFromController(args: {
  deps: BotControllerDependencies
  avatarUploads: BotAvatarUploadGate<BotStore>
  botId: string
  deleteFolder: boolean
  includePending: boolean
  permitRetired: boolean
}): Promise<{ deleted: boolean }> {
  const { deps, avatarUploads, botId, deleteFolder, includePending, permitRetired } = args
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(
    store,
    botId,
    includePending,
    permitRetired ? 'retired-delete' : 'delete'
  )
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, folderPath, botId)
  }
  await deps.deleteBotAutomations(botId)
  await deps.leaveBotGroups?.(botId)
  const workspace = findBotDeleteWorkspace(store, bot, folderPath, includePending)
  if (workspace) {
    await deps.deleteFolderWorkspace(workspace.id)
  }
  await suspendBotOwnSkillsSync(botId, folderPath, async () => {
    if (deleteFolder) {
      await deps.filesystem.removeTree(folderPath)
    }
    store.removeBot(bot)
  })
  avatarUploads.forget(bot.id)
  await persistBotStore(store)
  notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}

export type { Bot }
