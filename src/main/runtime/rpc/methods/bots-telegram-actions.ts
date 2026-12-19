// `orca telegram ...`: the calling chat names its bot, and its own host sends with that bot's token.
import type { Bot } from '../../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import {
  BotTelegramFind,
  BotTelegramPost
} from '../../../../shared/rpc-contract/bots-telegram-action-params'
import type { TelegramFindResult } from '../../../../shared/telegram-actions-contract'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../../bots/bot-look-around-policy'
import {
  resolveTelegramTarget,
  telegramContacts,
  telegramNotConnected,
  type TelegramContact
} from '../../../telegram/telegram-contacts'
import { postToTelegram } from '../../../telegram/telegram-post'
import { formatTelegramRef } from '../../../telegram/telegram-ref'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, type RpcContext } from '../core'
import { telegramRpc } from './bots-telegram'
import { ConnectorActError } from './connector-act-error'

/** The bot whose chat this host verified the call came from; a name or id in the call is never proof. */
function callingBot({ runtime, orchestrationCaller }: RpcContext, reads: boolean): Bot {
  const caller = sessionCallerOf(orchestrationCaller)
  const bot =
    caller && runtime.bots.enabled()
      ? botOfHomeWorkspace(runtime.bots.list(), caller.workspaceId)
      : null
  if (!caller || !bot) {
    throw new ConnectorActError(
      'not_a_bot_session',
      "This isn't a bot's chat. `orca telegram` acts as a bot: run it from a bot's chat or one of its automation runs, on the computer that runs the bot."
    )
  }
  if (runtime.lookAround.botOfTidyUp(caller.sessionId)) {
    throw new ConnectorActError('look_around_reads_only', REPLY_ONLY_REFUSAL)
  }
  if (!reads && runtime.lookAround.botOfLook(caller.sessionId)) {
    throw new ConnectorActError('look_around_reads_only', LOOK_AROUND_REFUSAL)
  }
  return bot
}

async function withContacts<T>(
  context: RpcContext,
  reads: boolean,
  act: (contacts: TelegramContact[]) => Promise<T> | T
): Promise<T> {
  if (!callingBot(context, reads).telegramBots?.length) {
    throw telegramNotConnected()
  }
  const answer = await telegramRpc.withHost(context, async (host) => ({
    ok: true,
    // Read again: the owner may have removed someone while the host started.
    value: await act(telegramContacts(host, callingBot(context, reads)))
  }))
  if (!answer.ok) {
    throw new ConnectorActError(
      'connector_not_connected',
      answer.error === BOT_TELEGRAM_OFF
        ? 'Telegram is turned off on this computer.'
        : `Telegram couldn't start on this computer (${answer.error}). Ask your owner to check it under Connectors → Telegram.`
    )
  }
  return answer.value
}

export const BOT_TELEGRAM_ACTION_METHODS = [
  defineMethod({
    name: 'bots.telegram.post',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramPost,
    handler: ({ target, text }, context) =>
      withContacts(context, false, (contacts) => {
        const { contact, ref } = resolveTelegramTarget(contacts, target)
        return postToTelegram(contact, ref, text)
      })
  }),
  defineMethod({
    name: 'bots.telegram.find',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramFind,
    handler: ({ query = '' }, context): Promise<TelegramFindResult> =>
      withContacts(context, true, (contacts) => ({
        matches: contacts
          .map(({ telegramBotId, chatId, label, kind, username }) => ({
            ref: formatTelegramRef({ telegramBotId, chatId }),
            label,
            kind,
            ...(username ? { username } : {})
          }))
          .filter(({ ref, label }) => `${label} ${ref}`.toLowerCase().includes(query.toLowerCase()))
      }))
  })
] as const
