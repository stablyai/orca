import type { TelegramMessage } from './telegram-api-types'

/** A message's words, or an album's captions, with the address each link hides: `label (url)`. */
export const telegramTextWithLinks = (msg: TelegramMessage): string =>
  (msg.album ?? [msg]).flatMap((m) => ownTextWithLinks(m).trim() || []).join('\n')

function ownTextWithLinks(msg: TelegramMessage): string {
  const text = msg.text ?? msg.caption ?? ''
  const addresses = (msg.entities ?? msg.caption_entities ?? [])
    .flatMap(({ type, offset, length, url }) => {
      const label = text.slice(offset, offset + length).trimEnd()
      return type === 'text_link' && url && label.trim() !== url
        ? [{ at: offset + label.length, url }]
        : []
    })
    .sort((a, b) => a.at - b.at)
  let out = ''
  let from = 0
  for (const { at, url } of addresses) {
    out += `${text.slice(from, at)} (${url})`
    from = at
  }
  return out + text.slice(from)
}
