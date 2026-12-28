// Recursive text extraction for Feishu/Lark interactive cards (Card 1.0/2.0 and downgraded 2D read-back).
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

const MAX_CARD_WALK_DEPTH = 12
// Lark shows no column past this one.
const MAX_TABLE_COLUMNS = 50
const CARD_FONT = /<font\b[^<>]*>|<\/font>/gi
const CARD_CHILD_ARRAY_KEYS = ['fields', 'elements', 'columns', 'actions'] as const
type CardLine = string | { tableRow: string }

/** `text` with the address its link hides: `label (href)`, or `text` alone when that already shows it. */
export function larkTextWithAddress(text: string, linkHref: unknown): string {
  const href = asLarkString(linkHref)?.trim()
  if (!href) {
    return text
  }
  const label = text.trim()
  return text.replace(label, () => (label && label !== href ? `${label} (${href})` : href))
}

function cardLinkHref(rec: LarkRawRecord): string | undefined {
  if (rec.tag === 'a') {
    return asLarkString(rec.href)
  }
  if (rec.tag === 'column_set' || rec.tag === 'column') {
    const action = asLarkRecord(rec.action)
    return asLarkString(asLarkRecord(action?.multi_url)?.url)
  }
  if (rec.tag !== 'button' && rec.tag !== 'interactive_container') {
    return undefined
  }
  const behaviors = Array.isArray(rec.behaviors) ? rec.behaviors.map(asLarkRecord) : []
  const openUrl = behaviors.find((behavior) => behavior?.type === 'open_url')
  const href = asLarkString(openUrl?.default_url)
  if (href !== undefined || rec.tag !== 'button') {
    return href
  }
  return asLarkString(rec.url) ?? asLarkString(asLarkRecord(rec.multi_url)?.url)
}

function extractCardNodeText(node: unknown): string {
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
  return larkTextWithAddress((text ?? '').replace(CARD_FONT, ''), cardLinkHref(rec))
}

function tableText(value: unknown): string {
  return (
    asLarkString(value)
      ?.replace(CARD_FONT, '')
      .replace(/[\r\n]+/g, ' ')
      .replaceAll('|', '\\|')
      .trim() ?? ''
  )
}

function tableCellText(value: unknown, type: unknown): string {
  if (type === 'options' && Array.isArray(value)) {
    return value
      .map((option) => tableText(asLarkRecord(option)?.text))
      .filter(Boolean)
      .join(', ')
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return tableText(value)
}

function collectTableLines(table: LarkRawRecord, lines: CardLine[]): void {
  if (!Array.isArray(table.columns) || !Array.isArray(table.rows)) {
    return
  }
  const names = new Set<string>()
  const columns = table.columns.slice(0, MAX_TABLE_COLUMNS).flatMap((item) => {
    const column = asLarkRecord(item)
    const name = asLarkString(column?.name)
    // Person cells contain account IDs, but the card shows names.
    if (!name || names.has(name) || column?.data_type === 'persons') {
      return []
    }
    names.add(name)
    return [{ name, label: tableText(column?.display_name), type: column?.data_type }]
  })
  const start = lines.length
  for (const item of table.rows) {
    const row = asLarkRecord(item)
    if (!row) {
      continue
    }
    const cells = columns.map(({ name, type }) => tableCellText(row[name], type))
    if (cells.some(Boolean)) {
      if (lines.length === start && columns.some((column) => column.label)) {
        lines.push({ tableRow: columns.map((column) => column.label).join(' | ') })
      }
      lines.push({ tableRow: cells.join(' | ') })
    }
  }
}

function collectCardLines(node: unknown, lines: CardLine[], depth: number): void {
  if (depth > MAX_CARD_WALK_DEPTH) {
    return
  }
  if (Array.isArray(node)) {
    // A mention's key must not run into the next word.
    const row = node
      .map(extractCardNodeText)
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
  if (rec.tag === 'table') {
    collectTableLines(rec, lines)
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
  const direct = extractCardNodeText(rec).trim()
  if (direct) {
    lines.push(direct)
  }
  for (const key of CARD_CHILD_ARRAY_KEYS) {
    const children = rec[key]
    if (Array.isArray(children)) {
      for (const child of children) {
        collectCardLines(child, lines, depth + 1)
      }
    }
  }
  if (rec.body) {
    collectCardLines(rec.body, lines, depth + 1)
  }
  if (rec.extra) {
    collectCardLines(rec.extra, lines, depth + 1)
  }
}

/** The card as its sender wrote it; Lark's normal form of a card never has a schema. */
export const isOriginalLarkCard2 = (content = ''): boolean => /"schema":\s*"2\.0"/.test(content)

/** Extracts text from a Feishu interactive card (Card 1.0/2.0 nested elements or 2D im/v1/messages read-back). */
export function extractLarkCardText(
  content: string | undefined,
  render?: (text: string, formatName: (name: string, offset: number) => string) => string
): string {
  try {
    const parsed = content ? asLarkRecord(JSON.parse(content)) : null
    if (!parsed) {
      return '[card]'
    }
    // A live event carries a card only as a picture, and the card as its bot wrote it in user_dsl.
    const written = asLarkString(parsed.user_dsl)
    const lines: CardLine[] = []
    collectCardLines(written ? JSON.parse(written) : parsed, lines, 0)
    if (!lines.length) {
      return '[card]'
    }
    const text = lines.map((line) => (typeof line === 'string' ? line : line.tableRow)).join('\n')
    if (!render) {
      return text
    }
    // Match offsets refer to the original text, even when a previous name changed its length.
    let index = 0
    let start = 0
    return render(text, (name, offset) => {
      while (index < lines.length) {
        const line = lines[index]
        const end = start + (typeof line === 'string' ? line.length : line.tableRow.length)
        if (offset <= end) {
          return typeof line === 'string' ? name : tableText(name)
        }
        start = end + 1
        index++
      }
      return name
    })
  } catch {
    return '[card]'
  }
}
