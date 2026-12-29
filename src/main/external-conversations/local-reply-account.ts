import { larkReplyAccount, parseLarkConversationExternalId } from '../lark/lark-message-text'
import {
  parseTelegramConversationExternalId,
  telegramReplyAccount
} from '../telegram/telegram-addressing'

// Each local connector's outbox account for a conversation, loaded with this module so a reply never
// waits on its connector's lazy start.
const LOCAL_REPLY_ACCOUNTS: Record<string, (externalId: string) => string | null> = {
  telegram: (id) => {
    const target = parseTelegramConversationExternalId(id)
    return target ? telegramReplyAccount(target.telegramBotId) : null
  },
  lark: (id) => {
    const parsed = parseLarkConversationExternalId(id)
    return parsed ? larkReplyAccount(parsed.appId) : null
  },
  // A binding's conversation id is its outbox account.
  imessage: (id) => (id.startsWith('imessage:') ? id : null)
}

export function localReplyAccount(key: { source: string; externalId: string }): string | null {
  return Object.hasOwn(LOCAL_REPLY_ACCOUNTS, key.source)
    ? LOCAL_REPLY_ACCOUNTS[key.source](key.externalId)
    : null
}
