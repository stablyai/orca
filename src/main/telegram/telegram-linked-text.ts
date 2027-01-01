import { findStrippableMentions } from './telegram-addressing'
import type { TelegramMessage, TelegramMessageEntity } from './telegram-api-types'

/** A message's words, or an album's captions, with the address each link hides: `label (url)`. */
export const telegramTextWithLinks = (msg: TelegramMessage, stripUsername?: string): string =>
  (msg.album ?? [msg]).flatMap((m) => ownTextWithLinks(m, stripUsername).trim() || []).join('\n')

function ownTextWithLinks(msg: TelegramMessage, stripUsername?: string): string {
  const text = msg.text ?? msg.caption ?? ''
  const entities = msg.entities ?? msg.caption_entities ?? []
  return textWithLinks(text, entities, stripUsername)
}

export function telegramQuoteWithLinks(
  { text, position }: NonNullable<TelegramMessage['quote']>,
  parent: TelegramMessage | undefined
): string {
  const source = parent?.text ?? parent?.caption
  const entities = parent?.text === undefined ? parent?.caption_entities : parent.entities
  // Check the excerpt at Telegram's approximate position before using the parent's ranges.
  if (
    !entities?.length ||
    position === undefined ||
    position < 0 ||
    !source?.startsWith(text, position)
  ) {
    return text
  }
  const quoteEnd = position + text.length
  const links = entities.flatMap((entity) => {
    const start = Math.max(position, entity.offset)
    const end = Math.min(quoteEnd, entity.offset + entity.length)
    return entity.type === 'text_link' && start < end
      ? [{ ...entity, offset: start - position, length: end - start }]
      : []
  })
  return links.length ? textWithLinks(text, links) : text
}

function textWithLinks(
  text: string,
  entities: readonly TelegramMessageEntity[],
  stripUsername?: string
): string {
  const addresses = entities.flatMap(({ type, offset, length, url }) => {
    const label = text.slice(offset, offset + length).trimEnd()
    const at = offset + label.length
    return type === 'text_link' && url && label.trim() !== url
      ? [{ at, end: at, value: ` (${url})` }]
      : []
  })
  // Entity offsets only fit the original text, so mentions go in the same pass that adds links.
  const mentions = stripUsername ? findStrippableMentions(text, stripUsername, entities) : []
  const edits = [...addresses, ...mentions.map((mention) => ({ ...mention, value: '' }))]
  let out = ''
  let from = 0
  for (const { at, end, value } of edits.sort((a, b) => a.at - b.at)) {
    out += text.slice(from, at) + value
    from = Math.max(from, end)
  }
  return out + text.slice(from)
}
