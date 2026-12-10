// Allowlist-enforced direct Telegram DM sending.
import { botTelegramBots, telegramMembersOf, type Bot } from '../../shared/bot-types'
import type { ConnectorTelegramSendResult } from '../../shared/connector-bot-telegram-contract'
import { redactTelegramTokenFromText } from './telegram-api-types'
import { deliverTelegramAnswer } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramHostService } from './telegram-host-service'

export type TelegramDirectSendResult =
  | { ok: true; value: ConnectorTelegramSendResult }
  | { ok: false; error: string }

/** Fail-closed authorization check: only the bot's owner or an explicit Telegram member may receive DMs. */
function isTelegramUserAllowed(
  cred: Pick<TelegramBotCredential, 'telegramBotId' | 'ownerUserId'>,
  bot: Pick<Bot, 'members'>,
  userId: string
): boolean {
  if (cred.ownerUserId === userId) {
    return true
  }
  return telegramMembersOf(bot.members, cred.telegramBotId).some((m) => m.id === userId)
}

/** Sends a proactive Telegram DM strictly to an allowlisted numeric user ID for `bot`. */
export async function sendTelegramDirectMessage(params: {
  host: TelegramHostService
  bot: Bot
  telegramBotId?: string
  userId: string
  text: string
}): Promise<TelegramDirectSendResult> {
  const links = botTelegramBots(params.bot)
  const chosenId =
    params.telegramBotId ?? (links.length === 1 ? links[0]!.telegramBotId : undefined)
  if (!chosenId) {
    return {
      ok: false,
      error: links.length === 0 ? 'telegram_not_connected' : 'telegram_bot_ambiguous'
    }
  }
  const cred = params.host.getCredential(chosenId)
  const client = params.host.getClient(chosenId)
  if (
    !links.some((link) => link.telegramBotId === chosenId) ||
    !cred?.ownerUserId ||
    !client ||
    cred.botId !== params.bot.id
  ) {
    return { ok: false, error: 'telegram_not_connected' }
  }
  if (!isTelegramUserAllowed(cred, params.bot, params.userId)) {
    return { ok: false, error: 'recipient_not_allowed' }
  }
  const chatId = Number(params.userId)
  if (!Number.isSafeInteger(chatId) || chatId <= 0) {
    return { ok: false, error: 'invalid_user_id' }
  }
  const target = { telegramBotId: chosenId, chatId, kind: 'dm' as const }
  const externalId = `telegram:${chosenId}:${chatId}:dm`
  try {
    const sent = await deliverTelegramAnswer({
      client,
      stateStore: params.host.stateStore,
      externalId,
      target,
      markdown: params.text,
      botName: params.bot.name
    })
    const first = sent[0]
    if (!first) {
      return { ok: false, error: 'telegram_reply_empty' }
    }
    return {
      ok: true,
      value: {
        telegramBotId: chosenId,
        chatId,
        messageId: first.message_id
      }
    }
  } catch (error) {
    const msg = redactTelegramTokenFromText(error instanceof Error ? error.message : String(error))
    return { ok: false, error: msg || 'telegram_send_failed' }
  }
}
