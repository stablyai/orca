// `orca telegram ...`: the calling chat names its bot, and its own host sends with that bot's token.
import type { Bot } from '../../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BOT_TELEGRAM_OFF } from '../../../../shared/connector-bot-telegram-contract'
import {
  BotTelegramAttach,
  BotTelegramCheck,
  BotTelegramDelete,
  BotTelegramEdit,
  BotTelegramFind,
  BotTelegramPin,
  BotTelegramPost,
  BotTelegramReact
} from '../../../../shared/rpc-contract/bots-telegram-action-params'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../../bots/bot-look-around-policy'
import { prepareOutboundFiles } from '../../../local-connectors/outbound-files'
import { checkTelegram, findInTelegram } from '../../../telegram/telegram-action-reads'
import {
  requireStillAllowed,
  resolveTelegramPlace,
  telegramNotConnected,
  type TelegramPlace
} from '../../../telegram/telegram-action-target'
import {
  attachTelegramFile,
  deleteTelegramMessage,
  editTelegramMessage,
  pinInTelegram,
  postTelegramText,
  reactInTelegram,
  type StillAllowed
} from '../../../telegram/telegram-actions'
import type { TelegramHostService } from '../../../telegram/telegram-host-service'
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

async function asCallingBot<T>(
  context: RpcContext,
  act: (host: TelegramHostService, bot: Bot) => Promise<T>,
  { reads = false }: { reads?: boolean } = {}
): Promise<T> {
  if (!callingBot(context, reads).telegramBots?.length) {
    throw telegramNotConnected()
  }
  const answer = await telegramRpc.withHost(context, async (host) => ({
    ok: true,
    // Read again: the owner may have removed a chat while the host started.
    value: await act(host, callingBot(context, reads))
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

const atPlace = <T>(
  context: RpcContext,
  { target, topic }: { target?: string; topic?: number },
  act: (host: TelegramHostService, place: TelegramPlace, stillAllowed: StillAllowed) => Promise<T>
) =>
  asCallingBot(context, (host, bot) => {
    const place = resolveTelegramPlace(host, bot, target, topic)
    return act(host, place, () => requireStillAllowed(host, callingBot(context, false), place))
  })

export const BOT_TELEGRAM_ACTION_METHODS = [
  defineMethod({
    name: 'bots.telegram.post',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramPost,
    handler: (params, context) =>
      atPlace(context, params, async (host, place, stillAllowed) =>
        postTelegramText(
          host,
          place,
          params.text,
          await prepareOutboundFiles('telegram', params.files ?? []),
          stillAllowed
        )
      )
  }),
  defineMethod({
    name: 'bots.telegram.attach',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramAttach,
    handler: (params, context) =>
      atPlace(context, params, async (host, place, stillAllowed) => {
        const [file] = await prepareOutboundFiles('telegram', [params.file])
        return attachTelegramFile(host, place, file!, params.text, stillAllowed)
      })
  }),
  defineMethod({
    name: 'bots.telegram.react',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramReact,
    handler: ({ ref, emoji, remove }, context) =>
      atPlace(context, { target: ref }, (_host, place) =>
        reactInTelegram(place, remove ? undefined : emoji)
      )
  }),
  defineMethod({
    name: 'bots.telegram.edit',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramEdit,
    handler: ({ ref, text }, context) =>
      atPlace(context, { target: ref }, (host, place, stillAllowed) =>
        editTelegramMessage(host, place, text, stillAllowed)
      )
  }),
  defineMethod({
    name: 'bots.telegram.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramDelete,
    handler: ({ ref }, context) =>
      atPlace(context, { target: ref }, (host, place, stillAllowed) =>
        deleteTelegramMessage(host, place, stillAllowed)
      )
  }),
  defineMethod({
    name: 'bots.telegram.pin',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramPin,
    handler: ({ ref, unpin }, context) =>
      atPlace(context, { target: ref }, (_host, place) => pinInTelegram(place, unpin === true))
  }),
  defineMethod({
    name: 'bots.telegram.check',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramCheck,
    handler: ({ target }, context) =>
      asCallingBot(context, (host, bot) => checkTelegram(host, bot, target), { reads: true })
  }),
  defineMethod({
    name: 'bots.telegram.find',
    permission: 'workspace',
    share: 'not-shared',
    params: BotTelegramFind,
    handler: ({ query }, context) =>
      asCallingBot(context, (host, bot) => findInTelegram(host, bot, query ?? ''), { reads: true })
  })
] as const
