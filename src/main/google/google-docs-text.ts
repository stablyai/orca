// A Google Doc's structure as text: headings, lists and tables kept as Markdown, open suggestions
// marked inline, and the doc's exact text with its positions, so edits name text instead of indexes.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { escapeRegex } from '#shared/text/regex-escaping'
import {
  EmbeddedObjectSchema,
  ParagraphElementSchema,
  pictureLabel,
  renderParagraphElement,
  type ParagraphElement
} from './google-docs-paragraph-element'

// Docs' line break inside a paragraph (Shift+Enter).
export const VERTICAL_TAB = String.fromCharCode(11)

type Element = {
  startIndex?: number
  endIndex?: number
  paragraph?: {
    elements?: ParagraphElement[]
    paragraphStyle?: { namedStyleType?: string }
    bullet?: { listId?: string; nestingLevel?: number }
    positionedObjectIds?: string[]
  }
  table?: { tableRows?: { tableCells?: { content?: Element[] }[] }[] }
}
const ElementSchema: z.ZodType<Element> = lazyZodSchema(() =>
  z.lazy(() =>
    z.object({
      startIndex: z.number().optional(),
      endIndex: z.number().optional(),
      paragraph: z
        .object({
          elements: z.array(ParagraphElementSchema).optional(),
          paragraphStyle: z.object({ namedStyleType: z.string().optional() }).optional(),
          bullet: z
            .object({ listId: z.string().optional(), nestingLevel: z.number().optional() })
            .optional(),
          positionedObjectIds: z.array(z.string().catch('')).optional().catch(undefined)
        })
        .optional(),
      table: z
        .object({
          tableRows: z
            .array(
              z.object({
                tableCells: z
                  .array(z.object({ content: z.array(ElementSchema).optional() }))
                  .optional()
              })
            )
            .optional()
        })
        .optional()
    })
  )
)
const Segment = lazyZodSchema(() => z.object({ content: z.array(ElementSchema).default([]) }))
const DocumentTabSchema = lazyZodSchema(() =>
  z.object({
    body: Segment.optional(),
    headers: z.record(z.string(), Segment).optional(),
    footers: z.record(z.string(), Segment).optional(),
    footnotes: z.record(z.string(), Segment).optional(),
    inlineObjects: z
      .record(
        z.string(),
        z.object({ inlineObjectProperties: EmbeddedObjectSchema.optional() }).catch({})
      )
      .optional()
      .catch(undefined),
    positionedObjects: z
      .record(
        z.string(),
        z
          .object({
            positionedObjectProperties: EmbeddedObjectSchema.optional().catch(undefined),
            suggestedInsertionId: z.string().optional().catch(undefined),
            suggestedDeletionIds: z.array(z.string()).optional().catch(undefined)
          })
          .catch({})
      )
      .optional()
      .catch(undefined),
    lists: z
      .record(
        z.string(),
        z.object({
          listProperties: z
            .object({
              nestingLevels: z.array(z.object({ glyphType: z.string().optional() })).optional()
            })
            .optional()
        })
      )
      .optional()
  })
)
type Tab = {
  tabProperties?: { tabId?: string; title?: string }
  documentTab?: z.infer<typeof DocumentTabSchema>
  childTabs?: Tab[]
}
const TabSchema: z.ZodType<Tab> = lazyZodSchema(() =>
  z.lazy(() =>
    z.object({
      tabProperties: z
        .object({ tabId: z.string().optional(), title: z.string().optional() })
        .optional(),
      documentTab: DocumentTabSchema.optional(),
      childTabs: z.array(TabSchema).optional()
    })
  )
)
export const DocumentSchema = lazyZodSchema(() =>
  z.object({
    documentId: z.string(),
    revisionId: z.string().optional(),
    title: z.string().default(''),
    tabs: z.array(TabSchema).default([]),
    body: Segment.optional(),
    footnotes: z.record(z.string(), Segment).optional()
  })
)
export type GoogleDocument = z.infer<typeof DocumentSchema>

/** Every tab, children after their parent, as one list. */
export function flatTabs(doc: GoogleDocument): Tab[] {
  const all: Tab[] = []
  const walk = (tabs: Tab[]) => {
    for (const tab of tabs) {
      all.push(tab)
      walk(tab.childTabs ?? [])
    }
  }
  const legacy = { documentTab: { body: doc.body, footnotes: doc.footnotes } }
  walk(doc.tabs.length ? doc.tabs : [legacy])
  return all
}

const NUMBERED = /DECIMAL|ALPHA|ROMAN/
const HEADING = /^HEADING_(\d)$/

/** The doc as Markdown-like text, and how many open suggestions it has. */
export function renderDocument(doc: GoogleDocument): { text: string; suggestions: number } {
  const suggestions = new Set<string>()
  const tabs = flatTabs(doc)
  const parts = tabs.map((tab, tabIndex) => {
    const lists = tab.documentTab?.lists ?? {}
    const footnotes = new Map<string, string>()
    // A picture beside the text belongs to the paragraph it is attached to.
    const floatingPictures = (element: Element) =>
      (element.paragraph?.positionedObjectIds ?? []).map((id) => {
        const object = tab.documentTab?.positionedObjects?.[id]
        const inserted = object?.suggestedInsertionId
        const textRun = {
          content: pictureLabel(object?.positionedObjectProperties),
          suggestedInsertionIds: inserted ? [inserted] : undefined,
          suggestedDeletionIds: object?.suggestedDeletionIds
        }
        return `${renderParagraphElement({ textRun }, suggestions)} `
      })
    const paragraphText = (element: Element) =>
      (element.paragraph?.elements ?? [])
        .map((part) => {
          const picture = part.inlineObjectElement
          if (picture) {
            const object = tab.documentTab?.inlineObjects?.[picture.inlineObjectId ?? '']
            return renderParagraphElement(
              { textRun: { ...picture, content: pictureLabel(object?.inlineObjectProperties) } },
              suggestions
            )
          }
          const reference = part.footnoteReference
          const id = reference?.footnoteId
          if (!id || !reference || part.textRun) {
            return renderParagraphElement(part, suggestions)
          }
          const label =
            footnotes.get(id) ??
            `${tabs.length > 1 ? `${tabIndex + 1}-` : ''}${reference.footnoteNumber || footnotes.size + 1}`
          footnotes.set(id, label)
          return renderParagraphElement(
            { textRun: { ...reference, content: `[^${label}]` } },
            suggestions
          )
        })
        .join('')
        .replaceAll(VERTICAL_TAB, '\n')
    const render = (content: Element[]): string[] =>
      content.flatMap((element) => {
        if (element.table) {
          const rows = (element.table.tableRows ?? []).map(
            (row) =>
              `| ${(row.tableCells ?? [])
                .map((cell) =>
                  render(cell.content ?? [])
                    .join(' ')
                    // A raw line break inside a cell would end the Markdown row.
                    .replaceAll('\n', '<br>')
                    .replace(/\|/g, '\\|')
                )
                .join(' | ')} |`
          )
          const width = (element.table.tableRows?.[0]?.tableCells ?? []).length
          return rows.length ? [rows[0] ?? '', `|${' --- |'.repeat(width)}`, ...rows.slice(1)] : []
        }
        if (!element.paragraph) {
          return []
        }
        const text = [...floatingPictures(element), paragraphText(element)].join('')
        const style = element.paragraph.paragraphStyle?.namedStyleType ?? ''
        const heading = HEADING.exec(style)?.[1]
        const bullet = element.paragraph.bullet
        if (bullet) {
          const level = bullet.nestingLevel ?? 0
          const glyph =
            lists[bullet.listId ?? '']?.listProperties?.nestingLevels?.[level]?.glyphType
          return [`${'  '.repeat(level)}${glyph && NUMBERED.test(glyph) ? '1.' : '-'} ${text}`]
        }
        return [
          heading
            ? `${'#'.repeat(Number(heading))} ${text}`
            : style === 'TITLE'
              ? `# ${text}`
              : text
        ]
      })
    const body = render(tab.documentTab?.body?.content ?? []).join('\n')
    const notes = [...footnotes].map(([id, label]) => {
      const content = tab.documentTab?.footnotes?.[id]?.content
      const lines = (content ? render(content).join('\n') : '(footnote content unavailable)').split(
        '\n'
      )
      return [
        `[^${label}]: ${lines[0] ?? ''}`,
        ...lines.slice(1).map((line) => `    ${line}`)
      ].join('\n')
    })
    const text = [body, ...notes].join('\n\n')
    const title = tab.tabProperties?.title
    return tabs.length > 1 && title ? `=== Tab: ${title} ===\n${text}` : text
  })
  return {
    text: parts
      .join('\n\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    suggestions: suggestions.size
  }
}

/** A stretch of the doc's exact text and the doc position of each of its characters. */
export type DocText = {
  tabId?: string
  text: string
  at: number[]
  body: boolean
  /** In a table cell, where `docs read` shows a line break as `<br>`. */
  inCell: boolean
}

function canJoinCellParagraph(paragraph: NonNullable<Element['paragraph']>): boolean {
  const style = paragraph.paragraphStyle?.namedStyleType ?? ''
  if (paragraph.bullet || style === 'TITLE' || HEADING.test(style)) {
    return false
  }
  return !paragraph.elements?.some(
    ({ textRun }) => textRun?.suggestedInsertionIds?.length || textRun?.suggestedDeletionIds?.length
  )
}

function collectDocumentTexts(doc: GoogleDocument, joinBodyParagraphs: boolean): DocText[] {
  const texts: DocText[] = []
  for (const tab of flatTabs(doc)) {
    const tabId = tab.tabProperties?.tabId
    const segments = [
      { content: tab.documentTab?.body?.content ?? [], body: true },
      ...[tab.documentTab?.headers, tab.documentTab?.footers, tab.documentTab?.footnotes].flatMap(
        (group) =>
          Object.values(group ?? {}).map((segment) => ({ content: segment.content, body: false }))
      )
    ]
    for (const segment of segments) {
      if (joinBodyParagraphs && !segment.body) {
        continue
      }
      const collect = (content: Element[], inCell: boolean) => {
        const canJoin = (element: Element | undefined): boolean =>
          joinBodyParagraphs &&
          Boolean(element?.paragraph && (!inCell || canJoinCellParagraph(element.paragraph)))
        let found: DocText | undefined
        for (const [index, element] of content.entries()) {
          for (const row of element.table?.tableRows ?? []) {
            for (const cell of row.tableCells ?? []) {
              collect(cell.content ?? [], true)
            }
          }
          if (!element.paragraph || element.table) {
            found = undefined
            continue
          }
          const joinsNext = canJoin(element) && canJoin(content[index + 1])
          let lastRun = ''
          for (const part of element.paragraph.elements ?? []) {
            // An image, footnote or other non-text element breaks an exact text match.
            if (!part.textRun) {
              found = undefined
              continue
            }
            const content = part.textRun.content ?? ''
            if (!content) {
              continue
            }
            if (!found) {
              found = {
                ...(tabId ? { tabId } : {}),
                text: '',
                at: [],
                body: segment.body,
                inCell
              }
              texts.push(found)
            }
            // `docs read` joins a cell's paragraphs with a space.
            found.text += inCell && joinsNext ? content.replace(/\n$/, ' ') : content
            for (let i = 0; i < content.length; i++) {
              found.at.push((part.startIndex ?? 0) + i)
            }
            lastRun = content
          }
          if (!joinsNext || !lastRun.endsWith('\n')) {
            found = undefined
          }
        }
      }
      collect(segment.content, false)
    }
  }
  return texts
}

/** The exact text of every body, header, footer and footnote, as Google matches against it. */
export function documentTexts(doc: GoogleDocument): DocText[] {
  return collectDocumentTexts(doc, false)
}

/** Body text runs for comment anchoring, joining paragraphs as `docs read` displays them. */
export function bodyCommentTexts(doc: GoogleDocument): DocText[] {
  return collectDocumentTexts(doc, true)
}

/** Where `needle` occurs in the doc's paragraphs, without overlaps. */
export function findInDocument(
  texts: DocText[],
  needle: string,
  matchCase: boolean
): { text: DocText; start: number; end: number }[] {
  const fold = (value: string) => (matchCase ? value : value.toLowerCase())
  const wanted = fold(needle)
  const found: { text: DocText; start: number; end: number }[] = []
  for (const text of texts) {
    const haystack = fold(text.text)
    for (
      let at = haystack.indexOf(wanted);
      at >= 0;
      at = haystack.indexOf(wanted, at + wanted.length)
    ) {
      found.push({ text, start: at, end: at + wanted.length })
    }
  }
  return found
}

/**
 * `quote` as `docs read` shows it in a table cell, where at least one `<br>` is a line break. Group 1
 * is the passage; the match itself is empty, so overlapping passages are found too.
 */
export function quoteAcrossBreaks(quote: string): RegExp | undefined {
  const parts = quote.split('<br>').map(escapeRegex)
  return parts.length > 1
    ? new RegExp(`(?!${parts.join('<br>')})(?=(${parts.join(`(?:<br>|${VERTICAL_TAB})`)}))`, 'g')
    : undefined
}

/**
 * Every passage `docs read` shows as `quote`, including overlapping occurrences, whether a line
 * break appears as `\n` outside a table cell or `<br>` inside one.
 */
export function findQuote(texts: DocText[], quote: string): ReturnType<typeof findInDocument> {
  const normalized = quote.replaceAll('\r\n', '\n')
  const literal = escapeRegex(normalized)
  // `docs read` shows any longer gap as one blank line; the lookbehind counts each gap once.
  const acrossGaps = literal.replace(/\n{2,}/g, '(?<!\\n)\\n{2,}')
  const outsideCells = [new RegExp(`(?=(${acrossGaps}))`, 'g')]
  // A cell quote may be literal or copied with Markdown pipe escapes from `docs read`.
  const cellPatterns = (cellQuote: string) => {
    const exact = new RegExp(`(?=(${escapeRegex(cellQuote)}))`, 'g')
    const acrossBreaks = quoteAcrossBreaks(cellQuote)
    return acrossBreaks ? [exact, acrossBreaks] : [exact]
  }
  const literalCell = cellPatterns(normalized)
  const unescaped = normalized.replaceAll('\\|', '|')
  const unescapedCell = unescaped === normalized ? [] : cellPatterns(unescaped)
  const literalVerticalTab = normalized.includes(VERTICAL_TAB)
  const found: ReturnType<typeof findInDocument> = []
  for (const text of texts) {
    const haystack =
      text.inCell || literalVerticalTab ? text.text : text.text.replaceAll(VERTICAL_TAB, '\n')
    const collect = (patterns: RegExp[]) => {
      const matches: ReturnType<typeof findInDocument> = []
      for (const pattern of patterns) {
        for (const match of haystack.matchAll(pattern)) {
          matches.push({ text, start: match.index, end: match.index + match[1].length })
        }
      }
      return matches
    }
    const literalMatches = collect(text.inCell ? literalCell : outsideCells)
    for (const match of literalMatches) {
      found.push(match)
    }
    if (text.inCell && unescapedCell.length) {
      for (const match of collect(unescapedCell)) {
        if (!literalMatches.some(({ start, end }) => start <= match.start && match.end <= end)) {
          found.push(match)
        }
      }
    }
  }
  return found
}
