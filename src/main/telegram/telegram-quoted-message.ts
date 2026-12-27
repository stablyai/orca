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
import { telegramTextWithLinks } from './telegram-linked-text'
import { hasTelegramAttachments, listTelegramAttachments } from './telegram-media'
import type { TelegramTrackedThread } from './telegram-state-codec'

/** The name Telegram gives a forward's first writer or channel: a label only, never a sender. */
export function forwardedFromName({ forward_origin: from }: TelegramMessage): string | undefined {
  const user = from?.sender_user
  const person = user?.first_name || user?.username ? displayNameOf(user) : from?.sender_user_name
  return shownConnectorName(person ?? (from?.sender_chat ?? from?.chat)?.title) ?? undefined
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
  const files = (parent ? listTelegramAttachments(parent) : []).map(
    ({ kind, name, mimeType: type }) => ({ kind, name, type })
  )
  const text = [
    msg.quote?.text || (parent && telegramTextWithLinks(parent)),
    formatConnectorFileLines(files, null, 'telegram')
  ]
    .filter(Boolean)
    .join('\n\n')
  if (!text) {
    return []
  }
  const { telegramBotId, ownerUserId } = botRef
  const from = parent?.from
  const access =
    from && String(from.id) === telegramBotId
      ? {}
      : quotedAuthorAccess(bot, 'telegram', telegramBotId, ownerUserId, String(msg.chat.id), {
          id: from && String(from.id),
          fromBot: from?.is_bot ?? false
        })
  return [{ kind: 'quoted', ...(from ? { name: displayNameOf(from) } : {}), ...access, text }]
}
