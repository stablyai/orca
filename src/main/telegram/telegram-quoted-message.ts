// What a Telegram message carries of others' words, as context for the agent: the message it replies
// to, and a forwarded text.
import type { Bot } from '#shared/bot-types'
import {
  formatConnectorFileLines,
  shownConnectorName
} from '#shared/connectors/connector-file-line'
import type { ConnectorContextItem } from '#shared/connectors/connector-cloud-contract'
import { quotedAuthorAccess } from '../local-connectors/sender-role'
import { displayNameOf, getRealReply, type TelegramBotRef } from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'
import { telegramQuoteWithLinks, telegramTextWithLinks } from './telegram-linked-text'
import { hasTelegramAttachments, listTelegramAttachments } from './telegram-media'
import type { TelegramTrackedThread } from './telegram-state-codec'

// More than combining marks and characters that draw nothing, such as what is left of an emoji.
const VISIBLE = /(?!\p{Default_Ignorable_Code_Point})[^\p{M}\s]/u
const visibleName = (name: string | undefined) => shownConnectorName(name)?.match(VISIBLE)?.input

/** The name Telegram gives a forward's first writer or channel: a label only, never a sender. */
function forwardedFromName(msg: TelegramMessage): string | undefined {
  const from = msg.forward_origin
  const user = from?.sender_user
  const chat = from?.sender_chat ?? from?.chat
  const full = user && `${user.first_name} ${user.last_name ?? ''}`
  const name =
    visibleName(full ?? from?.sender_user_name ?? chat?.title) ??
    visibleName(user?.username ?? chat?.username)
  return msg.album?.some((item) => forwardedFromName(item) !== name) ? undefined : name
}

/** The line above a forward's words where they stand under its forwarder's name; else empty. */
export function forwardedLabel(msg: TelegramMessage | undefined): string {
  const name = msg && forwardedFromName(msg)
  return msg?.forward_origin ? `Forwarded message${name ? ` from ${name}` : ''}:\n` : ''
}

/** `text` as its sender's own words, or, when they forwarded it, as a forwarded part beside them:
 *  Telegram sends a comment on a forward as a message of its own. */
export const splitForwardedText = (
  msg: TelegramMessage,
  text: string
): { text: string; forwarded: ConnectorContextItem[] } => {
  const name = forwardedFromName(msg)
  return msg.forward_origin && (text || hasTelegramAttachments(msg))
    ? {
        text: 'Forwarded message.',
        forwarded: text || name ? [{ kind: 'forwarded', name, text }] : []
      }
    : { text, forwarded: [] }
}

/** The quoted excerpt, or the whole message replied to, and its files. */
function quotedText(msg: TelegramMessage, parent: TelegramMessage | undefined): string {
  const files = (parent ? listTelegramAttachments(parent) : []).map(
    ({ kind, name, mimeType: type }) => ({ kind, name, type })
  )
  const quote = msg.quote
  let excerpt = quote?.text
  if (quote?.text) {
    // A folded album keeps the first item's quote but can borrow a later item's parent.
    const firstItem = msg.album?.[0]
    const quoteParent = firstItem ? getRealReply(firstItem) : parent
    const editDate = quoteParent?.edit_date
    // Telegram's timestamps cannot order an edit and a reply sent in the same second.
    if (editDate === undefined || editDate < msg.date) {
      excerpt = telegramQuoteWithLinks(quote, quoteParent)
    }
  }
  return [
    excerpt || (parent && telegramTextWithLinks(parent)),
    formatConnectorFileLines(files, null, 'telegram')
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Whether the quoted person may ask the bot; its own words need no note. */
function quotedAccess(
  { telegramBotId, ownerUserId }: Pick<TelegramBotRef, 'telegramBotId' | 'ownerUserId'>,
  bot: Pick<Bot, 'members'>,
  msg: TelegramMessage,
  parent: TelegramMessage | undefined
): ReturnType<typeof quotedAuthorAccess> {
  const from = parent?.from
  return from && String(from.id) === telegramBotId
    ? {}
    : quotedAuthorAccess(bot, 'telegram', telegramBotId, ownerUserId, String(msg.chat.id), {
        id: from && String(from.id),
        fromBot: from?.is_bot ?? false
      })
}

function quotedAuthorName(parent: TelegramMessage | undefined): string | undefined {
  const chat = parent?.sender_chat
  return chat
    ? (visibleName(chat.title) ?? visibleName(chat.username))
    : parent?.from && displayNameOf(parent.from)
}

export function quotedTelegramContext(
  botRef: Pick<TelegramBotRef, 'telegramBotId' | 'ownerUserId'>,
  bot: Pick<Bot, 'members'>,
  msg: TelegramMessage,
  ongoing?: Pick<TelegramTrackedThread, 'kind' | 'messageIds'> | null
): ConnectorContextItem[] {
  const parent = getRealReply(msg)
  // Every chain follow-up is a reply, so only an older message or a quote says what is meant.
  if (
    ongoing?.kind === 'chain' &&
    !msg.quote &&
    parent &&
    parent.message_id >= Math.max(...ongoing.messageIds)
  ) {
    return []
  }
  const text = quotedText(msg, parent)
  if (!text) {
    return []
  }
  const access = quotedAccess(botRef, bot, msg, parent)
  const author = quotedAuthorName(parent)
  return [
    {
      kind: 'quoted',
      ...(author ? { name: author } : {}),
      ...access,
      text: forwardedLabel(parent) + text
    }
  ]
}
