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

/** Cleanup a caller needs once the delete's checks pass and before the bot goes. It runs outside
 *  the controller's queue, so it may take its time; the bot can't be protected meanwhile. */
export type BotBeforeDelete = (bot: Bot) => Promise<void>

/** The saved record, once it passes the delete's checks; run inside the queue. A bot whose
 *  making failed (`unfinished`) goes even when protected, so a half-made bot never stays. */
export async function checkBotDelete(
  deps: BotControllerDependencies,
  { botId, deleteFolder }: BotDeleteParams,
  includePending: boolean,
  unfinished = false
): Promise<Bot> {
  const bot = requireStoredBot(requireBotStore(deps.getStore()), botId, includePending)
  if (!unfinished) {
    assertBotNotProtected(bot)
  }
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, botHomeFolder(bot, deps.botsRoot()), botId)
  }
  return bot
}

/** The delete itself, for the controller to run in its queue. */
export async function deleteStoredBot(
  deps: BotControllerDependencies,
  params: BotDeleteParams,
  includePending: boolean,
  forgetCached: (botId: string) => void,
  unfinished = false
): Promise<{ deleted: boolean }> {
  const { botId, deleteFolder } = params
  const store = requireBotStore(deps.getStore())
  const bot = await checkBotDelete(deps, params, includePending, unfinished)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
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
  forgetCached(bot.id)
  await persistBotStore(store)
  notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}

/** Bots past a delete's checks whose caller cleanup still runs, with how many such deletes. */
export class BotDeletionsInFlight {
  private readonly counts = new Map<string, number>()

  assertMayUpdate(bot: Bot, updates: Pick<Bot, 'protected'>): void {
    if (updates.protected === true && this.counts.has(bot.id)) {
      throw new Error(`Bot "${bot.name}" is being deleted, so it can't be protected now.`)
    }
  }

  begin(botId: string): void {
    this.counts.set(botId, (this.counts.get(botId) ?? 0) + 1)
  }

  end(botId: string): void {
    const left = (this.counts.get(botId) ?? 1) - 1
    if (left > 0) {
      this.counts.set(botId, left)
    } else {
      this.counts.delete(botId)
    }
  }
}

/** What a delete needs from its controller: its queue, the deletes in flight and its per-bot caches. */
export type BotDeleteContext = {
  deps: BotControllerDependencies
  deleting: BotDeletionsInFlight
  serialize: <T>(work: () => Promise<T>, suppressBotId?: string) => Promise<T>
  forgetCached: (botId: string) => void
}

/** Checks in the queue, then runs the caller's cleanup outside it, so other bots' writes and
 *  side-chat handovers don't wait on sign-outs. `update` won't protect the bot until it ends. */
export async function deleteBot(
  context: BotDeleteContext,
  params: BotDeleteParams,
  includePending: boolean,
  beforeDelete?: BotBeforeDelete
): Promise<{ deleted: boolean }> {
  const { deps, deleting, serialize, forgetCached } = context
  const remove = () =>
    serialize(() => deleteStoredBot(deps, params, includePending, forgetCached), params.botId)
  if (!beforeDelete) {
    return remove()
  }
  const bot = await serialize(async () => {
    const checked = await checkBotDelete(deps, params, includePending)
    deleting.begin(checked.id)
    return checked
  })
  try {
    await beforeDelete(bot)
    return await remove()
  } finally {
    deleting.end(bot.id)
  }
}

/** Removes a bot whose making failed, home folder and all, even if it was protected meanwhile. */
export function discardUnfinishedBot(
  { deps, serialize, forgetCached }: BotDeleteContext,
  botId: string,
  includePending: boolean
): Promise<{ deleted: boolean }> {
  const params = { botId, deleteFolder: true }
  return serialize(() => deleteStoredBot(deps, params, includePending, forgetCached, true), botId)
}
