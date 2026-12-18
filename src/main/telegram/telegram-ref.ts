// Refs `orca telegram` prints and takes: telegram:<telegramBotId>/<chatId>[:topic:<threadId>][:<messageId>].
// Message ids repeat across bots and chats, so a printed ref always names both. The bot may be left
// out of one typed by hand.
export type TelegramRef = {
  telegramBotId?: string
  chatId: number
  threadId?: number
  messageId?: number
}

const REF =
  /^telegram:(?:([1-9]\d{0,19})\/)?(-?[1-9]\d{0,15})(?::topic:([1-9]\d{0,15}))?(?::([1-9]\d{0,15}))?$/

export function formatTelegramRef(ref: TelegramRef): string {
  return [
    'telegram:',
    ref.telegramBotId === undefined ? '' : `${ref.telegramBotId}/`,
    ref.chatId,
    ref.threadId === undefined ? '' : `:topic:${ref.threadId}`,
    ref.messageId === undefined ? '' : `:${ref.messageId}`
  ].join('')
}

export function parseTelegramRef(text: string): TelegramRef | null {
  const match = REF.exec(text)
  if (!match) {
    return null
  }
  const [, telegramBotId, chat, thread, message] = match
  const ref: TelegramRef = {
    ...(telegramBotId ? { telegramBotId } : {}),
    chatId: Number(chat),
    ...(thread ? { threadId: Number(thread) } : {}),
    ...(message ? { messageId: Number(message) } : {})
  }
  return [ref.chatId, ref.threadId, ref.messageId].every(
    (id) => id === undefined || Number.isSafeInteger(id)
  )
    ? ref
    : null
}
