import { BOT_IS_UNAVAILABLE } from '#shared/bots/move/bot-move'
import { homeHandoff } from '../../../../../bots/workspaces/bot-home-replacement-finalization'
import { BotChat } from '../../../../../../shared/rpc-contract/bots-params'
import type { Bot } from '../../../../../../shared/bot-types'
import { botFirstKickoff } from '../../../../../../shared/bots/create/bot-import'
import { releaseReplacedHomes } from '../../../../../bots/workspaces/bot-home-chat-name'
import { retryBotKickoff } from '../../../../../bots/create/bot-kickoff-retry'
import { BotSessionRefusedError } from '../../../../../bots/chats/bot-session-refused-error'
import { requireStructuredHost, runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { SHARE_BY_BOT } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { callerHomeOf } from './caller-home'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** A kickoff retry reads each send's fingerprint first, and the chat from its start only once that
 *  shows Orca's kickoff (and, on Try again, the owner's sends to check none reached the agent).
 *  Naming every send keeps a refused one that left no row. */
function kickoffReads(runtime: RpcContext['runtime']) {
  const reads = async (id: string) => (await requireStructuredHost(runtime)).journalReads(id)
  return {
    fingerprints: async (id: string) => (await reads(id)).sendFingerprints(),
    snapshot: async (id: string, sends: readonly string[]) =>
      (
        await (
          await reads(id)
        ).operationWindow({
          caller: 'bots-kickoff',
          afterSequence: 0,
          operationIds: sends,
          withoutToolOutput: true
        })
      ).snapshot
  }
}

export async function sendOfferKickoff(runtime: RpcContext['runtime'], bot: Bot) {
  if (!bot.firstRun) {
    return
  }
  runtime.parts.bots.records.assertEnabled()
  if (bot.chatSessionId && (await kickoffReads(runtime).fingerprints(bot.chatSessionId)).length) {
    return
  }
  const { outcome } = await runtimeBotChats(runtime).sendToChat(
    bot.id,
    'owner',
    botFirstKickoff(bot),
    'bot-created'
  )
  if (outcome.kind === 'refused') {
    throw new BotSessionRefusedError(bot.agent, outcome.refusal)
  }
}

export const BOT_KICKOFF_METHODS = [
  defineMethod({
    name: 'bots.chat.open',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotChat,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      if (runtime.parts.bots.records.oldOwners.nameOf(params.botId) !== undefined) {
        throw new Error(BOT_IS_UNAVAILABLE)
      }
      const of = callerHomeOf(botShareScopeOf(context))
      const chats = runtimeBotChats(runtime)
      const current = () =>
        runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
      // Under the Home's lock, a Home replaced before replaced Homes were renamed is renamed too.
      const sessionId = await chats.ensure(params.botId, of, async (opened) => {
        const receipt = homeHandoff(opened, of)
        if (!receipt || receipt.stage === 4) {
          await releaseReplacedHomes(await requireStructuredHost(runtime), opened)
        }
      })
      const opened = current()
      const receipt = opened && homeHandoff(opened, of)
      if (receipt && receipt.sessionId === sessionId && receipt.stage < 4) {
        return chats.reset(params.botId, of, undefined, {
          expectedHomeSessionId: sessionId,
          resumeFinalization: true
        })
      }
      // The bot's page opens this, at launch too: a kickoff that ended silent gets its one retry.
      const bot = current()
      if (bot && of === 'owner') {
        void retryBotKickoff(bot, {
          ...kickoffReads(runtime),
          send: (botId) => chats.sendToChat(botId, 'owner', botFirstKickoff(bot), 'bot-created')
        }).catch((error: unknown) => console.warn('[bots] first-run kickoff retry failed:', error))
      }
      return { sessionId }
    }
  }),
  defineMethod({
    name: 'bots.kickoff.retry',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotChat,
    // A new bot's Try again: its first turn ended without a word.
    handler: async (params, { runtime }) => {
      runtime.parts.bots.records.assertEnabled()
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new InvalidArgumentError('bot_not_found')
      }
      const chats = runtimeBotChats(runtime)
      const retried = await retryBotKickoff(
        bot,
        {
          ...kickoffReads(runtime),
          send: (botId) => chats.sendToChat(botId, 'owner', botFirstKickoff(bot), 'bot-created')
        },
        true
      )
      return { retried }
    }
  })
]
