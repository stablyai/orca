// Sharing a bot by link: build the candidate, publish it, move or stop the bot's one link.
import type { Bot } from '#shared/bot-types'
import {
  BotSharePartView,
  BotSharePublish,
  BotSharePrepare,
  BotShareStatusParams,
  BotShareStop
} from '#shared/rpc-contract/bots-share-params'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'

export const BOT_SHARE_UNKNOWN_CALLER = 'Share a bot from Orca or its `orca` CLI.'

/** Anyone who can reach the bot through Orca (a window, a paired device, or an agent's `orca` CLI,
 *  here or over a pairing) can already read and paste its files, so all of them may share; only a
 *  client with no proven identity is refused. */
export function assertTrustedCaller(context: RpcContext): void {
  context.runtime.parts.bots.records.assertEnabled()
  if (!context.caller) {
    throw new InvalidArgumentError(BOT_SHARE_UNKNOWN_CALLER)
  }
}

function authorizedBot(context: RpcContext, botId: string): Bot {
  assertTrustedCaller(context)
  return botOf(context.runtime, botId)
}

function botOf(runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } }, botId: string): Bot {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('No such bot.')
  }
  return bot
}

export const BOT_SHARE_METHODS = [
  defineMethod({
    name: 'bots.share.prepare',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotSharePrepare,
    handler: async (
      { botId, setupNote, last, localOnly, skillsSession, reuseSkills, ...selection },
      context
    ) =>
      (await context.runtime.parts.bots.botShares()).prepare(
        authorizedBot(context, botId),
        selection,
        {
          setupNote,
          last,
          localOnly,
          session: skillsSession,
          reuseSkills
        }
      )
  }),
  defineMethod({
    name: 'bots.share.publish',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotSharePublish,
    handler: async ({ botId, candidateId, setupNote = '', link }, context) => {
      const bot = authorizedBot(context, botId)
      const shares = await context.runtime.parts.bots.botShares()
      return link
        ? shares.update(bot, candidateId, setupNote, link)
        : shares.publish(bot, candidateId, setupNote)
    }
  }),
  defineMethod({
    name: 'bots.share.view',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotSharePartView,
    handler: async ({ botId, candidateId, part }, context) => ({
      files: await (
        await context.runtime.parts.bots.botShares()
      ).view(authorizedBot(context, botId), candidateId, part)
    })
  }),
  defineMethod({
    name: 'bots.share.stop',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotShareStop,
    handler: async ({ shareId, botId }, context) => {
      assertTrustedCaller(context)
      return (await context.runtime.parts.bots.botShares()).stop(shareId, botId)
    }
  }),
  defineMethod({
    name: 'bots.share.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotShareStatusParams,
    // Every live bot link the owner has; botShareStatusOf reads one bot's from it.
    handler: async ({ botId }, context) => {
      assertTrustedCaller(context)
      return (await context.runtime.parts.bots.botShares()).list(
        context.runtime.parts.bots.records.list(),
        botId
      )
    }
  })
]
