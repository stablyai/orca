import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  BOT_REQUEST_TYPE_REFUSAL,
  botNotFound,
  botRequestRefusal,
  isBotRequestPurpose,
  type BotRequestPurpose
} from '../../../../../bots/bot-request-policy'
import { refuse, type ActingSender, type ReceivingBot } from './bot-recipient'

/** Every rule but the duplicate send, checked against the bot as it is then: run now and again just
 *  before storing, and after every wait. */
export function createBotRequestChatCheck(input: {
  runtime: Pick<OrcaRuntimeService, 'bots'>
  receiving: Pick<ReceivingBot, 'bot'>
  acting: Pick<ActingSender, 'bot' | 'worker'>
  type: string | undefined
  inGroup: boolean
}): (landsInOtherChat: boolean) => { bot: Bot; purpose: BotRequestPurpose } {
  const { runtime, receiving, acting, type, inGroup } = input
  return (landsInOtherChat) => {
    const bot = runtime.bots.list().find((entry) => entry.id === receiving.bot.id)
    const refusal = bot
      ? botRequestRefusal({
          enabled: runtime.bots.enabled(),
          target: bot,
          senderBotId: acting.bot?.id ?? null,
          toOtherChat: landsInOtherChat,
          type,
          fromWorker: acting.worker !== undefined,
          inGroup
        })
      : botNotFound(receiving.bot.name, runtime.bots.list())
    if (refusal || !bot || !isBotRequestPurpose(type)) {
      return refuse(refusal ?? BOT_REQUEST_TYPE_REFUSAL)
    }
    return { bot, purpose: type }
  }
}
