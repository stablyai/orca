import type { Bot } from '../../shared/bot-types'
import type { BotDeleteParams } from '../../shared/rpc-contract/bots-params'
import type { BotControllerDependencies } from './bot-controller'
import { requireBotStore, requireStoredBot, persistBotStore } from './bot-controller-store'
import { assertBotHomePathNotMoving } from './bot-home-move-journal'
import { assertBotOwnsHome, botHomeFolder } from './bot-home'

export class BotDeletions {
  private readonly pending = new Set<string>()

  assertAvailable(botId: string): void {
    if (this.pending.has(botId)) {
      throw new Error('This bot is being deleted. Wait for deletion to finish.')
    }
  }

  async run(
    deps: BotControllerDependencies,
    input: BotDeleteParams,
    includePending: boolean,
    serialize: <T>(work: () => Promise<T>) => Promise<T>,
    beforeDelete?: (bot: Bot) => Promise<void>
  ) {
    const { botId } = input
    if (!beforeDelete) {
      return serialize(async () => {
        this.assertAvailable(botId)
        return deleteStoredBot(deps, input, includePending)
      })
    }
    // External tool cleanup can wait on a CLI. Reserve only this bot while
    // it runs and re-read the registration in the queue before deletion.
    const bot = await serialize(async () => {
      this.assertAvailable(botId)
      const current = requireStoredBot(requireBotStore(deps.getStore()), botId, includePending)
      await assertBotHomePathNotMoving(botHomeFolder(current, deps.botsRoot()))
      this.pending.add(botId)
      return current
    })
    try {
      await beforeDelete(bot)
      return await serialize(() => deleteStoredBot(deps, input, includePending, bot))
    } finally {
      this.pending.delete(botId)
    }
  }
}

async function deleteStoredBot(
  deps: BotControllerDependencies,
  { botId, deleteFolder }: BotDeleteParams,
  includePending: boolean,
  expected?: Bot
): Promise<{ deleted: boolean }> {
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId, includePending)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  await assertBotHomePathNotMoving(folderPath)
  if (
    expected &&
    (bot.folder !== expected.folder || bot.folderWorkspaceId !== expected.folderWorkspaceId)
  ) {
    throw new Error('The bot home changed during cleanup. Reopen Bot settings.')
  }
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
