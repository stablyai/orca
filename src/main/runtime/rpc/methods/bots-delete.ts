// `bots.delete`: the owner's press on a delete-offer card. Agents are refused here, and the
// fingerprint the card showed is recomputed before anything goes.
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { BotDelete } from '../../../../shared/rpc-contract/bots-params'
import { composioSetupHomes } from '../../../composio/composio-setup-homes'
import { googleSetupRuns } from '../../../google/google-setup-runs'
import { botHomeFolder } from '../../../bots/bot-home'
import { botOfSession } from '../../../bots/bot-session-tabs'
import {
  drainDeletedBotTools,
  dropDeletedBotTools,
  endBotToolDeletion,
  listBotToolsForDeletion,
  type BotToolCatalog
} from '../../../bots/deleted-bot-tool-cleanup'
import { refuseUnsavedFolderDrafts } from '../../repositories/folder-workspace-deletion'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'
import { composioBotsOf } from './bots-composio'
import { readBotDeleteImpact } from './bots-delete-offer'
import { releaseDeletedBotLinks } from './bots-home-release'
import { forgetDeletedBotTools } from './bots-tools'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'

export const BOT_DELETE_METHOD = defineMethod({
  name: 'bots.delete',
  ...notShared('workspace'),
  params: BotDelete,
  handler: async (params, context) => {
    const { runtime } = context
    ownerOnly(context, 'Only your owner deletes a bot, in Orca.')
    // The desktop's existing destructive confirmation is an owner press too; a bot-proposed delete
    // goes through the card and must carry its offer id and fingerprint.
    const fromCard = params.deleteOfferId !== undefined && params.fingerprint !== undefined
    const callerBot = params.callerSessionId
      ? botOfSession(runtime.bots, params.callerSessionId)
      : null
    if (callerBot && callerBot.id === params.botId) {
      throw new InvalidArgumentError(
        "A bot can't delete itself. Ask your owner to run this from Orca."
      )
    }
    const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
    if (bot && fromCard) {
      const current = await readBotDeleteImpact(runtime, bot, params.deleteFolder === true)
      if (
        !current.coverage.chats ||
        !current.coverage.worktrees ||
        !current.coverage.workers ||
        !current.coverage.items ||
        !current.coverage.worktreesComplete ||
        current.coverage.missing.length > 0
      ) {
        throw new InvalidArgumentError(
          'The delete impact could not be read completely. Refresh the card and approve again.'
        )
      }
      if (current.fingerprint !== params.fingerprint) {
        throw new InvalidArgumentError(
          'The bot changed since its card was shown. Refresh the card and approve again.'
        )
      }
    }
    if (bot) {
      // Its home's purge would drop unsaved editor text, as on the desktop. No credentials yet.
      refuseUnsavedFolderDrafts(runtime.requireStore(), bot.folderWorkspaceId)
    }
    const latest = bot ? runtime.bots.list().find((entry) => entry.id === params.botId) : undefined
    if (bot && latest && latest.updatedAt !== bot.updatedAt) {
      throw new InvalidArgumentError(
        'The bot changed since its card was shown. Refresh the card and approve again.'
      )
    }
    const botsHere = () => runtime.bots.list()
    const catalog: BotToolCatalog = {
      hasBot: (botId) => botsHere().some((entry) => entry.id === botId),
      holdsFolder: (folder) =>
        botsHere().some(
          (entry) =>
            normalizeRuntimePathForComparison(botHomeFolder(entry)) ===
            normalizeRuntimePathForComparison(folder)
        )
    }
    // Earlier deletes whose sign-in cleanup failed or was cut short; never a bot still here.
    void drainDeletedBotTools(catalog).catch((error: unknown) =>
      console.warn("[bots] finishing earlier deleted bots' sign-in cleanup failed", error)
    )
    if (bot) {
      // Listed before the delete, so a failure after it, or a crash, is finished on a later pass.
      // Neither removes anything while the bot is still here, so a stale refusal keeps sign-ins.
      await composioBotsOf(runtime).willDelete(bot.id)
      await listBotToolsForDeletion({ botId: bot.id, folder: botHomeFolder(bot) })
    }
    const deleted = await runtime.bots
      .delete({
        ...params,
        ...(latest ? { expectedUpdatedAt: latest.updatedAt } : {})
      })
      .catch(async (error: unknown) => {
        // A refusal leaves the bot here: drop its entry, so no later pass removes its sign-ins.
        if (bot && botsHere().some((entry) => entry.id === bot.id)) {
          await dropDeletedBotTools(bot.id)
          endBotToolDeletion(bot.id)
        }
        // Gone from the catalog without a result means the delete did not commit: the entry stays,
        // and keeps its guard for this session, while the next session's catalog decides.
        if (error instanceof Error && error.message === 'bot_changed') {
          throw new InvalidArgumentError(
            'The bot changed since its card was shown. Refresh the card and approve again.'
          )
        }
        throw error
      })
    // The bot is gone now: each step runs even when another fails, and none fails the delete.
    if (bot && deleted.deleted) {
      await settle('signing out its tools', async () => {
        await forgetDeletedBotTools(runtime, bot)
        await dropDeletedBotTools(bot.id)
      })
      await settle('releasing its links', () => releaseDeletedBotLinks(runtime, bot))
      await settle('its Composio cleanup', () => composioBotsOf(runtime).forget(bot.id))
    }
    if (bot) {
      // The delete has settled: a drain may now finish any entry it left, and one it kept is retried.
      endBotToolDeletion(bot.id)
    }
    await settle('dropping its unread requests', () =>
      dropUnreadBotRequests(runtime, params.botId, 'deleted')
    )
    await settle('forgetting its Google setup', () => googleSetupRuns().forget(params.botId))
    await settle('forgetting its Composio setup', () => composioSetupHomes().forget(params.botId))
    return deleted
  }
})

async function settle(step: string, work: () => unknown): Promise<void> {
  try {
    await work()
  } catch (error) {
    console.warn(`[bots] after deleting a bot, ${step} failed:`, error)
  }
}
