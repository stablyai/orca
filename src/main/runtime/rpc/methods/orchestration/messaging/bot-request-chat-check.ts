import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose,
  type BotRequestPurpose
} from '../../../../../bots/requests/bot-request-policy'
import { assertOwnGroupSeat } from './bot-group-request-chat'
import { refuse, type ActingSender, type ReceivingBot } from './bot-recipient'

/** Every rule but the duplicate send, checked against the bot as it is then: run now and again just
 *  before storing, and after every wait. */
export function createBotRequestChatCheck(input: {
  runtime: OrcaRuntimeService
  receiving: ReceivingBot
  acting: Pick<ActingSender, 'bot' | 'worker' | 'sessionId'>
  type: string | undefined
  inGroup: boolean
}): (landsInOtherChat: boolean) => { bot: Bot; purpose: BotRequestPurpose } {
  const { runtime, receiving, acting, type, inGroup } = input
  return (landsInOtherChat) => {
    assertOwnGroupSeat(runtime, acting.worker ? null : acting.sessionId, receiving)
    const records = runtime.parts.bots.records
    const bot = records.list().find((entry) => entry.id === receiving.bot.id)
    const refusal = bot
      ? botRequestRefusal({
          enabled: records.enabled(),
          target: bot,
          senderBotId: acting.bot?.id ?? null,
          toOtherChat: landsInOtherChat,
          type,
          fromWorker: acting.worker !== undefined,
          inGroup
        })
      : botNotFound(receiving.bot.name, records.list())
    if (refusal || !bot || !isBotRequestPurpose(type)) {
      return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
    }
    return { bot, purpose: type }
  }
}
