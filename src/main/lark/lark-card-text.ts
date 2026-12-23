// Recursive text extraction for Feishu/Lark interactive cards (Card 1.0/2.0 and downgraded 2D read-back).
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

const MAX_CARD_WALK_DEPTH = 12
const CARD_FONT = /<font\b[^>]*>|<\/font>/gi
const CARD_CHILD_ARRAY_KEYS = ['fields', 'elements', 'columns', 'actions'] as const

/** `text` with the address its link hides: `label (href)`, or `text` alone when that already shows it. */
export function larkTextWithAddress(text: string, linkHref: unknown): string {
  const href = asLarkString(linkHref)?.trim()
  if (!href) {
    return text
  }
  const label = text.trim()
  // Mention keys are replaced in the finished text, so an address must not hold one.
  const address = href.replace(/@(?=_user_\d|_all)/gi, '%40')
  return text.replace(label, () => (label && label !== href ? `${label} (${address})` : address))
}

function cardLinkHref(rec: LarkRawRecord): string | undefined {
  if (rec.tag === 'a') {
    return asLarkString(rec.href)
  }
  if (rec.tag !== 'button') {
    return undefined
  }
  const behaviors = Array.isArray(rec.behaviors) ? rec.behaviors.map(asLarkRecord) : []
  return (
    asLarkString(behaviors.find((behavior) => behavior?.type === 'open_url')?.default_url) ??
    asLarkString(rec.url) ??
    asLarkString(asLarkRecord(rec.multi_url)?.url)
  )
}

/** `shownHrefs`: a card often links one address from its text and its button; it is written once. */
function extractCardNodeText(node: unknown, shownHrefs: Set<string>): string {
  const rec = asLarkRecord(node)
  if (!rec) {
    return ''
  }
  const text =
    asLarkString(rec.content) ??
    asLarkString(rec.text) ??
    asLarkString(asLarkRecord(rec.text)?.content)
  if (!text && rec.tag === 'at') {
    const name = asLarkString(rec.user_name) ?? asLarkString(rec.user_id)
    return name && !name.startsWith('@') ? `@${name}` : (name ?? '')
  }
  const words = (text ?? '').replace(CARD_FONT, '')
  const href = cardLinkHref(rec)
  if (!href || shownHrefs.has(href)) {
    return words
  }
  shownHrefs.add(href)
  return larkTextWithAddress(words, href)
}

function collectCardLines(
  node: unknown,
  lines: string[],
  depth: number,
  shownHrefs: Set<string>
): void {
  if (depth > MAX_CARD_WALK_DEPTH) {
    return
  }
  if (Array.isArray(node)) {
    // A mention's key must not run into the next word.
    const row = node
      .map((part) => extractCardNodeText(part, shownHrefs))
      .reduce(
        (text, part) => text + (/@_user_\d+$/.test(text) && /^\w/.test(part) ? ' ' : '') + part,
        ''
      )
      .trim()
    if (row) {
      lines.push(row)
    }
    return
  }
  const rec = asLarkRecord(node)
  if (!rec) {
    return
  }
  const header = asLarkRecord(rec.header)
  const title =
    asLarkString(rec.title) ??
    asLarkString(asLarkRecord(rec.title)?.content) ??
    asLarkString(asLarkRecord(header?.title)?.content)
  if (title?.trim()) {
    lines.push(title.trim())
  }
  const subtitle = asLarkString(asLarkRecord(header?.subtitle)?.content)
  if (subtitle?.trim()) {
    lines.push(subtitle.trim())
  }
  const direct = extractCardNodeText(rec, shownHrefs).trim()
  if (direct) {
    lines.push(direct)
  }
  for (const key of CARD_CHILD_ARRAY_KEYS) {
    const children = rec[key]
    if (Array.isArray(children)) {
      for (const child of children) {
        collectCardLines(child, lines, depth + 1, shownHrefs)
      }
    }
  }
  if (rec.body) {
    collectCardLines(rec.body, lines, depth + 1, shownHrefs)
  }
  if (rec.extra) {
    collectCardLines(rec.extra, lines, depth + 1, shownHrefs)
  }
}

/** The card as its sender wrote it; Lark's normal form of a card never has a schema. */
export const isOriginalLarkCard2 = (content = ''): boolean => /"schema":\s*"2\.0"/.test(content)

/** Extracts text from a Feishu interactive card (Card 1.0/2.0 nested elements or 2D im/v1/messages read-back). */
export function extractLarkCardText(content: string | undefined): string {
  try {
    const parsed = content ? asLarkRecord(JSON.parse(content)) : null
    if (!parsed) {
      return '[card]'
    }
    // A live event carries a card only as a picture, and the card as its bot wrote it in user_dsl.
    const written = asLarkString(parsed.user_dsl)
    const lines: string[] = []
    collectCardLines(written ? JSON.parse(written) : parsed, lines, 0, new Set())
    return lines.length > 0 ? lines.join('\n') : '[card]'
  } catch {
    return '[card]'
  }
}
