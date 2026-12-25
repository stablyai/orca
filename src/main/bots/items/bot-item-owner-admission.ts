// Synchronous admission-time owning-bot resolution for Orca-authored item mail: reads only the
// authoritative `itemOwner` persisted in `messages.payload` and the in-memory bot catalog (zero DB I/O).
import type { Bot } from '../../../shared/bot-types'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../shared/bots/items/bot-item-note-runs'
import {
  normalizeBotItemOwner,
  parseBotItemMailOwner,
  type BotItemOwner
} from '../../../shared/bots/items/bot-item-owner'
import type { StructuredMailItemOwner } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'

const botNamesByCatalog = new WeakMap<readonly Pick<Bot, 'id' | 'name'>[], Map<string, string>>()

function botNamesFor(list: readonly Pick<Bot, 'id' | 'name'>[]): Map<string, string> {
  let names = botNamesByCatalog.get(list)
  if (!names) {
    names = new Map(list.map((entry) => [entry.id, entry.name]))
    botNamesByCatalog.set(list, names)
  }
  return names
}

/** Read the owning bot persisted on an Orca-authored item-mail row; returns null for legacy rows. */
export function botItemOwnerOfMail(
  bots: () => readonly Pick<Bot, 'id' | 'name'>[]
): StructuredMailItemOwner {
  return (message): BotItemOwner | null => {
    if (
      message.from_handle !== BOT_ITEM_MAIL_SENDER ||
      !message.id.startsWith(BOT_ITEM_MAIL_ID_PREFIX)
    ) {
      return null
    }
    const persisted = parseBotItemMailOwner(message.payload)
    if (!persisted) {
      return null
    }
    const liveName = botNamesFor(bots()).get(persisted.botId)
    return normalizeBotItemOwner(persisted.botId, liveName ?? persisted.name) ?? persisted
  }
}
