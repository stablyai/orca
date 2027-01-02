import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { notifyLocalBotOwnershipGone } from '../../persistence/window-ownership-item-gone'
import type { Bot } from '#shared/bot-types'
import type { BotDeleteParams } from '#shared/rpc-contract/bots-params'
import type { BotControllerDependencies } from './bot-controller'
import {
  findBotDeleteWorkspace,
  persistBotStore,
  requireBotStore,
  requireStoredBot
} from './bot-controller-store'
import { assertBotOwnsHome, botHomeFolder } from '../workspaces/bot-home'
import { suspendBotOwnSkillsSync } from '../skills/bot-own-skills-suspend'
import type { BotShareRoles } from '../team-share/bot-share-roles'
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
  { deps, forgetCached, shareRoles }: BotDeleteContext,
  params: BotDeleteParams,
  includePending: boolean,
  unfinished = false,
  moved = false
): Promise<{ deleted: boolean }> {
  const { botId, deleteFolder } = params
  const store = requireBotStore(deps.getStore())
  const bot = await checkBotDelete(deps, params, includePending, unfinished)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  // After the checks that refuse a delete; a failure leaves the bot, and its logins, to retry.
  await deps.forgetLogins?.(botId)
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
    const mark = store.parts.bots.getBotOfferRow('botMark', bot.id)
    if (mark) {
      // The cloud keeps a bot that ever moved until it hears that a person deleted it.
      store.parts.bots.saveBotOfferRow('botMark', bot.id, { ...mark, deleted: true })
    }
  })
  forgetCached(bot.id)
  await persistBotStore(store)
  notifyLocalBotOwnershipGone(bot.folderWorkspaceId)
  await shareRoles
    .saveTeams(new Map([[bot.id, null]]), moved ? bot.id : undefined, moved ? undefined : bot)
    .catch((error: unknown) => console.warn('[bots] a deleted bot’s team stayed', error))
  await deps.forgetBot?.(bot.id)
  deps.notifyBotsWritten(true)
  return { deleted: true }
}

/** Deletes of one bot take turns, so none frees its home folder for a new bot while another still
 *  clears the tools and sign-ins kept there. Also knows whose caller cleanup is running. */
export class BotDeletionsInFlight {
  private readonly turns = new Map<string, Promise<void>>()
  private readonly cleaning = new Set<string>()

  assertMayProtect(bot: Bot): void {
    if (this.cleaning.has(bot.id)) {
      throw new Error(`Bot "${bot.name}" is being deleted, so it can't be protected now.`)
    }
  }

  inTurn<T>(botId: string, work: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.turns, botId, work)
  }

  begin(botId: string): void {
    this.cleaning.add(botId)
  }

  end(botId: string): void {
    this.cleaning.delete(botId)
  }
}

/** What a delete needs from its controller: its queue, the deletes in flight, its per-bot caches
 *  and the teams its bots are shared with. */
export type BotDeleteContext = {
  deps: BotControllerDependencies
  deleting: BotDeletionsInFlight
  serialize: <T>(work: () => Promise<T>, suppressBotId?: string) => Promise<T>
  forgetCached: (botId: string) => void
  shareRoles: Pick<BotShareRoles, 'saveTeams'>
}

/** Checks in the queue, then runs the caller's cleanup outside it, so other bots' writes and
 *  side-chat handovers don't wait on sign-outs. `setProtected` won't protect the bot until it ends. */
export function deleteBot(
  context: BotDeleteContext,
  params: BotDeleteParams,
  includePending: boolean,
  beforeDelete?: BotBeforeDelete,
  moved = false
): Promise<{ deleted: boolean }> {
  const { deps, deleting, serialize } = context
  const remove = () =>
    serialize(() => deleteStoredBot(context, params, includePending, false, moved), params.botId)
  return deleting.inTurn(params.botId, async () => {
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
  })
}

/** Removes a bot whose making failed, home folder and all, even if it was protected meanwhile.
 *  `beforeDelete` runs in the bot's turn: an owner's delete waiting behind this one finds no bot. */
export function discardUnfinishedBot(
  context: BotDeleteContext,
  botId: string,
  includePending: boolean,
  beforeDelete?: BotBeforeDelete
): Promise<{ deleted: boolean }> {
  const { deps, deleting, serialize } = context
  const params = { botId, deleteFolder: true }
  return deleting.inTurn(botId, async () => {
    if (beforeDelete) {
      await beforeDelete(await serialize(() => checkBotDelete(deps, params, includePending, true)))
    }
    return serialize(() => deleteStoredBot(context, params, includePending, true), botId)
  })
}
