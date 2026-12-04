// `bots.delete`: the owner's press on a delete-offer card. Agents are refused here, and the
// fingerprint the card showed is recomputed before anything goes.
import { BotDelete } from '../../../../shared/rpc-contract/bots-params'
import { composioSetupHomes } from '../../../composio/composio-setup-homes'
import { googleSetupRuns } from '../../../google/google-setup-runs'
import { botOfSession } from '../../../bots/bot-session-tabs'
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
    const deleted = await runtime.bots
      .delete({
        ...params,
        ...(latest ? { expectedUpdatedAt: latest.updatedAt } : {})
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === 'bot_changed') {
          throw new InvalidArgumentError(
            'The bot changed since its card was shown. Refresh the card and approve again.'
          )
        }
        throw error
      })
    if (bot && deleted.deleted) {
      // Only after the serialized delete succeeded, so a stale refusal leaves sign-ins intact.
      await composioBotsOf(runtime).willDelete(bot.id)
      await forgetDeletedBotTools(runtime, bot)
      releaseDeletedBotLinks(runtime, bot)
      await composioBotsOf(runtime).forget(bot.id)
    }
    await dropUnreadBotRequests(runtime, params.botId, 'deleted')
    googleSetupRuns().forget(params.botId)
    await composioSetupHomes().forget(params.botId)
    return deleted
  }
})
