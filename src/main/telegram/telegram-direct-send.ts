// Allowlist-enforced direct Telegram DM sending and deduped mid-turn reply delivery.
import { botMemberSource, botTelegramBots, type Bot, type BotMember } from '../../shared/bot-types'
import type {
  ConnectorTelegramAllowlistUserInput,
  ConnectorTelegramSendResult
} from '../../shared/connector-bot-telegram-contract'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { redactTelegramTokenFromText } from './telegram-api-types'
import { deliverTelegramAnswer } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramHostService } from './telegram-host-service'

const MAX_REPLY_DEDUPE_ENTRIES = 500

export type TelegramDirectSendResult =
  | { ok: true; value: ConnectorTelegramSendResult }
  | { ok: false; error: string }

/** Merges additional numeric Telegram user IDs into `bot.members` without duplicating owner or existing rows. */
export function mergeTelegramAllowlistMembers(
  existing: readonly BotMember[],
  telegramBotId: string,
  ownerUserId: string,
  allowedUsers?: readonly ConnectorTelegramAllowlistUserInput[]
): BotMember[] | undefined {
  if (!allowedUsers?.length) {
    return undefined
  }
  const seen = new Set(
    existing
      .filter(
        (m) =>
          botMemberSource(m) === 'telegram' && (!m.workspaceId || m.workspaceId === telegramBotId)
      )
      .map((m) => m.id)
  )
  const added: BotMember[] = []
  for (const entry of allowedUsers) {
    const id = entry.userId.trim()
    if (!id || id === ownerUserId || seen.has(id)) {
      continue
    }
    seen.add(id)
    added.push({
      id,
      name: entry.name?.trim() || id,
      source: 'telegram',
      workspaceId: telegramBotId
    })
  }
  return added.length > 0 ? [...existing, ...added] : undefined
}

/** Fail-closed authorization check: only the bot's owner or an explicit Telegram member may receive DMs. */
export function isTelegramUserAllowed(
  cred: Pick<TelegramBotCredential, 'telegramBotId' | 'ownerUserId'>,
  bot: Pick<Bot, 'members'>,
  userId: string
): boolean {
  if (!userId) {
    return false
  }
  if (cred.ownerUserId && cred.ownerUserId === userId) {
    return true
  }
  return bot.members.some(
    (m) =>
      botMemberSource(m) === 'telegram' &&
      m.id === userId &&
      (!m.workspaceId || m.workspaceId === cred.telegramBotId)
  )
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
  if (!cred || !client || cred.botId !== params.bot.id) {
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

/** Bounded deduplicated mid-turn reply helper for `connector.reply` on Telegram conversations. */
export class TelegramMidTurnReplies {
  private readonly sent = new Map<string, string | Error>()
  private readonly pending = new Map<string, Promise<string>>()

  async deliver(
    host: TelegramHostService,
    externalId: string,
    replyId: string,
    markdown: string
  ): Promise<{ status: 'posted'; messageId: string } | null> {
    const dedupeKey = `${externalId}\0${replyId}`
    const existing = this.sent.get(dedupeKey)
    if (existing instanceof Error) {
      throw existing
    }
    if (existing) {
      return { status: 'posted', messageId: existing }
    }
    const pending = this.pending.get(dedupeKey)
    if (pending) {
      return { status: 'posted', messageId: await pending }
    }
    const target = parseTelegramConversationExternalId(externalId)
    const client = target ? host.getClient(target.telegramBotId) : null
    if (!target || !client) {
      return null
    }
    const cred = host.getCredential(target.telegramBotId)
    const botName = cred?.botName ?? 'Orca'
    let accepted = false
    const delivery = deliverTelegramAnswer({
      client,
      stateStore: host.stateStore,
      externalId,
      target,
      markdown,
      botName,
      onFirstMessage: () => {
        accepted = true
      }
    })
      .then(([first]) => {
        if (!first) {
          throw new Error('telegram_reply_empty')
        }
        const messageId = String(first.message_id)
        this.remember(dedupeKey, messageId)
        return messageId
      })
      .catch((error: unknown) => {
        if (!accepted) {
          throw error
        }
        const partial = new Error('telegram_reply_partial')
        this.remember(dedupeKey, partial)
        throw partial
      })
    this.pending.set(dedupeKey, delivery)
    try {
      return { status: 'posted', messageId: await delivery }
    } finally {
      this.pending.delete(dedupeKey)
    }
  }

  private remember(key: string, messageId: string | Error): void {
    this.sent.set(key, messageId)
    if (this.sent.size > MAX_REPLY_DEDUPE_ENTRIES) {
      const oldest = this.sent.keys().next().value
      if (oldest !== undefined) {
        this.sent.delete(oldest)
      }
    }
  }
}
