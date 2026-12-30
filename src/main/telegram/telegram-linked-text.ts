import { findStrippableMentions } from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'

/** A message's words, or an album's captions, with the address each link hides: `label (url)`. */
export const telegramTextWithLinks = (msg: TelegramMessage, stripUsername?: string): string =>
  (msg.album ?? [msg]).flatMap((m) => ownTextWithLinks(m, stripUsername).trim() || []).join('\n')

function ownTextWithLinks(msg: TelegramMessage, stripUsername?: string): string {
  const text = msg.text ?? msg.caption ?? ''
  const entities = msg.entities ?? msg.caption_entities ?? []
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
