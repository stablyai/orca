// Markdown to Docs edits, for `orca docs append` (the Docs API takes no Markdown): headings, bullet
// and numbered lists, bold, italic, code and links. Tables and quotes go in as plain lines.

import { createMarkdownFenceTracker } from '../../shared/markdown/markdown-fence-scanner'
import { GLOB_DOUBLE_STAR_PATTERN } from '../../shared/markdown/markdown-glob-stars'
import { codeSpanEnds, IMAGE_DESTINATION, matchLinkDestination } from './google-docs-markdown-scan'
import { markdownHardBreaks } from './google-docs-hard-breaks'

type Span = { start: number; end: number; bold?: true; italic?: true; code?: true; link?: string }
type Paragraph = { start: number; end: number; heading?: number; list?: 'bullet' | 'numbered' }
type ParagraphStyle = Omit<Paragraph, 'start' | 'end'>

export type MarkdownText = { text: string; paragraphs: Paragraph[]; spans: Span[] }

// CommonMark's ASCII punctuation: the characters a backslash escapes.
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.source
const ESCAPED_PUNCTUATION = new RegExp(String.raw`\\(${PUNCTUATION})`, 'g')
const ESCAPE_OR_BACKTICKS = new RegExp(`${ESCAPED_PUNCTUATION.source}|(\`+)`, 'g')
const LABEL = String.raw`((?:\\.|[^[\]\\])+)`
// An image goes in as a link on its alt text; a linked image keeps only its outer link.
const LINK_LABEL = String.raw`\[!\[${LABEL}\]${IMAGE_DESTINATION}\]\(|!?\[${LABEL}\]\(`
// CommonMark flanking: a literal `src/** ` or `f(**kwargs)` must not pair with a later marker.
const SAME_LINE_BOLD = String.raw`(?:(?!\\?(?:\s\*\*\S|[([{]\*\*[\p{L}\p{N}_]))(?:\\[^\n\v]|[^\\\n\v]))+?(?<!\s)`
// Italic may hold whole bold runs: `*italic with **bold** inside*`.
const ITALIC_HELD_BOLD = String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?![\s*])(?:\\[^\n\v]|[^*\\\n\v])+?(?<!\s)(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?!\*)`
const SAME_LINE_ITALIC = String.raw`(?:\\[^\n\v]|[^*\\\s])(?:\\[^\n\v]|[^*\\\n\v]|${ITALIC_HELD_BOLD})*?(?<!\s)(?!(?<=[([{])\*+[\p{L}\p{N}_])`
// Across a wrap the rule is strict; on one line `**Note:**text` still closes.
const WRAPPED_OPENER = String.raw`(?:(?<=(?:^|(?!\*)[\s\p{P}\p{S}])\*{1,3})|(?![\p{P}\p{S}]))`
const WRAPPED_CLOSER = String.raw`(?<!\s)(?!(?<=[\p{P}\p{S}])\*{1,3}[^\s\p{P}\p{S}])`
const WRAPPED_BOLD = String.raw`${WRAPPED_OPENER}(?:(?!\\?(?:\s\*\*\S|(?!\\)[\p{P}\p{S}]\*\*[^\s\p{P}\p{S}]))(?:\\.|[^\\]))+?${WRAPPED_CLOSER}`
const WRAPPED_ITALIC = String.raw`(?<!(?<!\\)\*\*)${WRAPPED_OPENER}(?:\\.|[^*\\\s])(?:\\.|[^*\\])*?${WRAPPED_CLOSER}(?!\*\*)`
const EMPHASIS = String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?!\s)((?:${SAME_LINE_BOLD}|${WRAPPED_BOLD})(?!${GLOB_DOUBLE_STAR_PATTERN})(?=\*\*))\*\*|(?<![\p{L}\p{M}\p{N}_])__(?!\s)((?:\\.|(?!__)[^\\])+?)(?<!\s)__(?!_*[\p{L}\p{M}\p{N}])|(?:(?<!(?<!\\)\*)|(?=\*[\p{L}\p{M}\p{N}]))\*((?:${SAME_LINE_ITALIC}|${WRAPPED_ITALIC})(?!${GLOB_DOUBLE_STAR_PATTERN}))\*|(?<![\p{L}\p{M}\p{N}_])_((?:\\.|[^_\\\s])(?:\\.|[^_\\])*?)(?<!\s)_(?!_*[\p{L}\p{M}\p{N}])`
const LABEL_INLINE = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${EMPHASIS}`, 'gsu')
const INLINE = new RegExp(`${LABEL_INLINE.source}|${LINK_LABEL}`, 'gsu')
// Why a copy: a shared pattern would lose its place in the caller's loop.
const NESTED_INLINE = new RegExp(LABEL_INLINE)
const MARK_AT = new RegExp(LABEL_INLINE.source, 'gsuy')
// Marks inside a run sit at word edges, so `2*3*4` and `src/*.ts, lib/*.ts` keep their stars.
const OPENS_WORD = /^(?:[\s([{"']|$)/u
const WORD_START = /^\\?[^\s!#$%&)*+,\-./:;<=>?@\\\]^_{|}~]/u
const WORD_END = /[^\s#$%&(*+\-/<=>@[\\^_{|~]$/u
const CLOSES_WORD = /^(?:[\s)\]}"']|[.,;:!?](?:[\s)\]}"']|$)|$)/u
const DESTINATION = String.raw`\]\((?:<[^<>\n]{0,2000}>|(?:\\.|[^()\\\s]|\([^()\s]*\))*)(?:\s+(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'))?\s*\)`
// A link destination, an autolink or a bare URL. Why 31: a longer scheme name would rescan a long word at every letter.
const LITERAL = new RegExp(
  String.raw`${DESTINATION}|<[a-z][a-z0-9+.-]{0,31}:[^\s<>]*>|[a-z][a-z0-9+.-]{0,31}:\/\/[^\s<>]*`,
  'giu'
)
const BRACKET = /\\.|[[\]]/gsu
// Italic that holds bold may also pass a link destination whole: `*see **this** in [docs](a*b*c)*`.
const ITALIC_PAST_LINKS = new RegExp(
  String.raw`(?:(?<!(?<!\\)\*)|(?=\*[\p{L}\p{M}\p{N}]))\*((?:\\[^\n\v]|[^*\\\s])(?:${DESTINATION}|\\[^\n\v]|[^*\\\n\v]|${ITALIC_HELD_BOLD})*?(?<!\s)(?!(?<=[([{])\*+[\p{L}\p{N}_])(?!${GLOB_DOUBLE_STAR_PATTERN}))\*`,
  'suy'
)

/** Decodes escapes in styled text, leaving code spans inside it as written. */
function decodeInlineText(inner: string): string {
  const codeEnds = codeSpanEnds(inner)
  let text = ''
  let last = 0
  for (const { 0: whole, 1: escaped, index } of inner.matchAll(ESCAPE_OR_BACKTICKS)) {
    if (index < last) {
      continue
    }
    const end = escaped === undefined ? codeEnds.get(index) : index + whole.length
    if (end === undefined) {
      continue
    }
    text += inner.slice(last, index) + (escaped ?? inner.slice(index, end))
    last = end
  }
  return text + inner.slice(last)
}

/** Links and URLs in a line, in order: they stay as written, so no mark may pair across or inside one. */
function literalRanges(line: string): [number, number][] {
  const ranges: [number, number][] = []
  const brackets = line.matchAll(BRACKET)
  let bracket = brackets.next()
  // The last unescaped bracket before the destination opens its label when it is a `[`.
  let open = -1
  for (const { 0: whole, index } of line.matchAll(LITERAL)) {
    let from = index
    if (whole.startsWith('](')) {
      for (; !bracket.done && bracket.value.index < index; bracket = brackets.next()) {
        const mark = bracket.value[0]
        open = mark === '[' ? bracket.value.index : mark === ']' ? -1 : open
      }
      if (open !== -1 && open < index - 1) {
        from = line[open - 1] === '!' ? open - 1 : open
      }
      open = -1
    }
    const previous = ranges.at(-1)
    if (previous && from < previous[1]) {
      previous[1] = index + whole.length
    } else {
      ranges.push([from, index + whole.length])
    }
  }
  return ranges
}

/** Whether one of the ordered `ranges` overlaps `[from, to)`. */
function overlaps(ranges: [number, number][], from: number, to: number): boolean {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (ranges[middle][1] <= from) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low < ranges.length && ranges[low][0] < to
}

/** Whether a code span that opens in `line[start, end)` is still open at `end`. */
function endsInsideCode(
  line: string,
  start: number,
  end: number,
  codeEnds: Map<number, number>
): boolean {
  let last = start
  for (const { 1: escaped, index } of line.slice(start, end).matchAll(ESCAPE_OR_BACKTICKS)) {
    if (escaped === undefined && start + index >= last) {
      last = codeEnds.get(start + index) ?? last
    }
  }
  return last > end
}

/** Whether a `**` in `line[start, end)` sits inside a code span. */
function boldInsideCode(
  line: string,
  start: number,
  end: number,
  codeEnds: Map<number, number>
): boolean {
  let last = start
  for (const { 1: escaped, index } of line.slice(start, end).matchAll(ESCAPE_OR_BACKTICKS)) {
    const codeEnd = codeEnds.get(start + index)
    if (escaped === undefined && start + index >= last && codeEnd !== undefined) {
      if (line.slice(start + index, Math.min(codeEnd, end)).includes('**')) {
        return true
      }
      last = codeEnd
    }
  }
  return false
}

/** Whether the marker at `index` opens an italic run of its own, as it did before bold could hold italic. */
function opensItalic(line: string, index: number): boolean {
  MARK_AT.lastIndex = index
  const match = MARK_AT.exec(line)
  return (match?.[5] ?? match?.[6]) !== undefined
}

/** One line's inline marks: the text without them, and where each style goes. */
function inline(
  line: string,
  offset: number,
  marks = INLINE,
  // The style this text already sits in, when it is the inside of a bold or italic run.
  outer?: 'bold' | 'italic',
  // The text on each side of that run.
  around = { before: '', after: '' }
): { text: string; spans: Span[] } {
  const nested = outer !== undefined
  const codeEnds = codeSpanEnds(line)
  let literals: [number, number][] | undefined
  // Whether a run's own marks sit in a link or URL.
  const marksInLiteral = (from: number, to: number, marker: number): boolean => {
    literals ??= literalRanges(line)
    return overlaps(literals, from, from + marker) || overlaps(literals, to - marker, to)
  }
  let text = ''
  const spans: Span[] = []
  let last = 0
  let failedLinkRunEnd = -1
  marks.lastIndex = 0
  for (let match = marks.exec(line); match; match = marks.exec(line)) {
    const [, escaped, ticks, bold1, bold2, , italic2, linkedImage, label] = match
    let [whole, , , , , italic1] = match
    const linkText = linkedImage ?? label
    const codeEnd = ticks === undefined ? undefined : codeEnds.get(match.index)
    if (ticks !== undefined && codeEnd === undefined) {
      continue
    }
    const marker = (bold1 ?? bold2) === undefined ? 1 : 2
    const isEmphasis = (bold1 ?? bold2 ?? italic1 ?? italic2) !== undefined
    let matchEnd = marks.lastIndex
    // `*italic **bold** text*` was no run before this could hold bold.
    const holdsBold = italic1 !== undefined && /(?<!\\)\*\*/.test(italic1)
    let inner = bold1 ?? bold2 ?? italic1 ?? italic2 ?? ''
    const before = match.index === 0 ? around.before : line[match.index - 1]
    const atWordEdges = (run: string, end: number): boolean =>
      OPENS_WORD.test(before) &&
      WORD_START.test(run) &&
      WORD_END.test(run) &&
      CLOSES_WORD.test((line.slice(end, end + 2) + around.after).slice(0, 2))
    const heldBoldFits = (run: string, end: number): boolean =>
      atWordEdges(run, end) &&
      !endsInsideCode(line, match.index + 1, end - 1, codeEnds) &&
      !boldInsideCode(line, match.index, end, codeEnds) &&
      !marksInLiteral(match.index, end, 1)
    if (holdsBold && !heldBoldFits(inner, matchEnd)) {
      ITALIC_PAST_LINKS.lastIndex = match.index
      const wider = nested ? null : ITALIC_PAST_LINKS.exec(line)
      if (!wider || !heldBoldFits(wider[1], ITALIC_PAST_LINKS.lastIndex)) {
        marks.lastIndex = match.index + marker
        continue
      }
      ;[whole, italic1] = wider
      inner = italic1
      matchEnd = ITALIC_PAST_LINKS.lastIndex
    }
    if (
      isEmphasis &&
      (nested || /[\n\v]/.test(whole)) &&
      endsInsideCode(line, match.index + marker, matchEnd - marker, codeEnds)
    ) {
      marks.lastIndex = match.index + marker
      continue
    }
    // Why: only the other style is new inside a run; `*call __init__ here*` and a URL's `_` stay as written.
    if (
      isEmphasis &&
      nested &&
      ((marker === 2) === (outer === 'bold') ||
        bold2 !== undefined ||
        !atWordEdges(inner, matchEnd) ||
        marksInLiteral(match.index, matchEnd, marker))
    ) {
      marks.lastIndex = match.index + marker
      continue
    }
    let link: { url: string; end: number } | undefined
    if (linkText !== undefined) {
      const destStart = match.index + whole.length
      const matched =
        destStart < failedLinkRunEnd ? undefined : matchLinkDestination(line, destStart)
      if (!matched || 'failedRunEnd' in matched) {
        if (matched && 'failedRunEnd' in matched && matched.failedRunEnd > failedLinkRunEnd) {
          failedLinkRunEnd = matched.failedRunEnd
        }
        // Resume after `[` so escapes or styles inside a failed label still parse.
        marks.lastIndex = match.index + 1
        continue
      }
      link = matched
    }
    text += line.slice(last, match.index)
    last = codeEnd ?? link?.end ?? match.index + whole.length
    // Resume after a code span or link so nothing inside it is read as a mark.
    marks.lastIndex = last
    if (escaped !== undefined) {
      text += escaped
      continue
    }
    const start = offset + text.length
    if (ticks !== undefined && nested) {
      text += line.slice(match.index, last)
      continue
    }
    if (ticks !== undefined) {
      // Code spans keep backslashes literally; other inline text uses Markdown escapes.
      const code = line.slice(match.index + ticks.length, last - ticks.length).replaceAll('\n', ' ')
      // CommonMark strips one space from each side when both are there, unless it is all spaces.
      const padded = code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)
      text += padded ? code.slice(1, -1) : code
      spans.push({ start, end: offset + text.length, code: true })
      continue
    }
    if (link && linkText !== undefined) {
      const label = inline(linkText, start, LABEL_INLINE)
      text += label.text
      const url = link.url.replace(ESCAPED_PUNCTUATION, '$1')
      spans.push(...label.spans, { start, end: offset + text.length, link: url })
      continue
    }
    // Bold holds italic and italic holds bold (`***both***`, `**bold with *italic* inside**`).
    const isBold = bold1 !== undefined || bold2 !== undefined
    const within = isBold ? 'bold' : 'italic'
    // Why one level: two styles need no more, and deeper marker runs would rescan the line each time.
    let styled: { text: string; spans: Span[] }
    if (nested) {
      styled = { text: decodeInlineText(inner), spans: [] }
    } else if (holdsBold) {
      // Why: its code, links and `_marks_` were styled before, so they keep their styles.
      styled = inline(inner, start, marks)
      marks.lastIndex = last
    } else {
      styled = inline(inner, start, NESTED_INLINE, within, {
        before: line.slice(Math.max(0, match.index - 1), match.index),
        after: line.slice(last, last + 2)
      })
    }
    const next = line[last]
    if (
      !nested &&
      isBold &&
      next === whole[0] &&
      line[last + 1] !== next &&
      !endsInsideCode(line, match.index, last, codeEnds) &&
      !opensItalic(line, last)
    ) {
      // `**bold *both***` ends on its last two stars; `**bold***italic*` ends on its first two.
      const longer = inline(inner + next, start, NESTED_INLINE, within, {
        before: line.slice(Math.max(0, match.index - 1), match.index),
        after: line.slice(last + 1, last + 3)
      })
      if (longer.spans.some((span) => span.end === start + longer.text.length)) {
        styled = longer
        last += 1
        marks.lastIndex = last
      }
    }
    text += styled.text
    const end = offset + text.length
    spans.push(isBold ? { start, end, bold: true } : { start, end, italic: true }, ...styled.spans)
  }
  return { text: text + line.slice(last), spans }
}

const TABLE_DELIMITER = /^[\s:|-][\s:-]*\|[\s:|-]*$/

/** Whether a line under a list item starts a quote, an empty item or a table instead of wrapping it. */
function endsListItem(trimmed: string, next = ''): boolean {
  return (
    /^(?:>|(?:[-*+]|\d+[.)])$)/.test(trimmed) ||
    (trimmed.includes('|') && TABLE_DELIMITER.test(next.trim()))
  )
}

/** Where a line's indentation ends, up to `limit` columns, with tabs at stops of four. */
function indentation(line: string, limit = Infinity): { at: number; column: number } {
  let at = 0
  let column = 0
  for (; column < limit && (line[at] === ' ' || line[at] === '\t'); at += 1) {
    column = line[at] === '\t' ? column + 4 - (column % 4) : column + 1
  }
  return { at, column }
}

/** The line that closes a leading `---` block, or -1. */
function frontMatterEndLine(lines: string[]): number {
  return lines[0]?.trim() === '---'
    ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---')
    : -1
}

export async function markdownToDocText(markdown: string): Promise<MarkdownText> {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const hardBreaks = await markdownHardBreaks(lines)
  const frontMatterEnd = frontMatterEndLine(lines)
  const paragraphs: Paragraph[] = []
  const spans: Span[] = []
  const out: string[] = []
  // Where the items around the current one are indented, outermost first.
  const listColumns: number[] = []
  let length = 0
  const fence = createMarkdownFenceTracker()
  // A fence nested in a list item is indented; its code lines drop that many columns.
  let fenceIndent = 0
  // A soft-wrapped line continues the paragraph or list item above it.
  let open: 'paragraph' | 'item' | false = false
  let hardBreak: 'spaces' | 'backslash' | undefined
  // Held until its last line, so a style, link or code span can wrap onto the next line.
  // A soft wrap stays `\n` in it until written.
  let pending: { line: string; style: ParagraphStyle } | undefined
  // Only a paragraph outside a quote or table takes a `===` or `---` line under it as its heading mark.
  let underlinable = false
  const write = (line: string, style: ParagraphStyle, raw: boolean) => {
    const start = length + (out.length ? 1 : 0)
    const shown = raw ? { text: line, spans: [] } : inline(line, start)
    out.push(shown.text.replaceAll('\n', ' '))
    length = start + shown.text.length
    paragraphs.push({ start, end: length, ...style })
    spans.push(...shown.spans)
    if (raw) {
      spans.push({ start, end: length, code: true })
    }
  }
  const flush = () => {
    if (pending) {
      write(pending.line, pending.style, false)
      pending = undefined
    }
  }
  const push = (line: string, style: ParagraphStyle = {}) => {
    flush()
    pending = { line, style }
  }
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    const inCode = fence.insideFence
    if (!inCode || /^\s*(?:`{3,}|~{3,})[ \t]*$/.test(line)) {
      // Docs accepts backticks at any indentation. Tildes follow the shared scanner.
      fence.consume(trimmed.startsWith('```') ? trimmed : line.trimEnd())
    }
    if (inCode !== fence.insideFence) {
      fenceIndent = indentation(line).column
      open = false
      continue
    }
    if (inCode) {
      const { at, column } = indentation(line, fenceIndent)
      // A tab that crosses the fence's column keeps the rest of its width as spaces.
      flush()
      write(' '.repeat(Math.max(0, column - fenceIndent)) + line.slice(at), {}, true)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    const underline = index > frontMatterEnd && /^ {0,3}(?:(=+)|-+)[ \t]*$/.exec(line)
    if (
      underline &&
      open === 'paragraph' &&
      pending &&
      underlinable &&
      // A line outside a list item can't underline a paragraph inside it.
      listColumns.every((column) => column < indentation(line).column)
    ) {
      pending.style = { heading: underline[1] ? 1 : 2 }
      open = false
    } else if (
      !trimmed ||
      /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(trimmed) ||
      TABLE_DELIMITER.test(trimmed)
    ) {
      open = false
    } else if (heading) {
      // The optional closing run of #s is syntax; `C#` and `\#` stay text.
      push((heading[2] ?? '').replace(/(?<=^|[ \t])#+$/, '').trimEnd(), {
        heading: heading[1]?.length ?? 1
      })
      open = false
    } else if (item) {
      const { column } = indentation(line)
      while (listColumns.length > 0 && column < listColumns.at(-1)! + 2) {
        listColumns.pop()
      }
      // Nesting goes in as leading tabs, which Docs turns into list levels.
      push(`${'\t'.repeat(listColumns.length)}${item[3] ?? ''}`, {
        list: /\d/.test(item[2] ?? '') ? 'numbered' : 'bullet'
      })
      listColumns.push(column)
      open = item[3] ? 'item' : false
    } else if (
      open &&
      pending &&
      !trimmed.startsWith('|') &&
      !(open === 'item' && endsListItem(trimmed, lines[index + 1]))
    ) {
      // A vertical tab is Docs' line break inside the same paragraph.
      const above = hardBreak === 'backslash' ? pending.line.slice(0, -1) : pending.line
      pending.line = `${above}${hardBreak ? '\v' : '\n'}${trimmed.replace(/^>\s?/, '')}`
      underlinable &&= !trimmed.startsWith('>')
      hardBreak = hardBreaks.get(index)
      continue
    } else {
      push(trimmed.replace(/^>\s?/, ''))
      open = trimmed.startsWith('|') ? false : 'paragraph'
      underlinable = !trimmed.startsWith('>') && !TABLE_DELIMITER.test(lines[index - 1] ?? '')
    }
    // An unindented block that is no list item ends the list.
    if (!item && /^\S/.test(line)) {
      listColumns.length = 0
    }
    hardBreak = hardBreaks.get(index)
  }
  flush()
  return { text: out.join('\n'), paragraphs, spans }
}

/** The batchUpdate requests that insert `markdown` at `index`, styled, after an optional new line. */
export async function appendRequests(
  markdown: string,
  index: number,
  newParagraph: boolean
): Promise<unknown[]> {
  const converted = await markdownToDocText(markdown)
  if (converted.text.length === 0) {
    return []
  }
  const base = index + (newParagraph ? 1 : 0)
  const all = { startIndex: base, endIndex: base + converted.text.length }
  const range = (part: { start: number; end: number }) => ({
    startIndex: base + part.start,
    endIndex: base + Math.max(part.end, part.start + 1)
  })
  // Inserted text takes the style around it; clear that first, then apply the Markdown's own.
  const requests: unknown[] = [
    { insertText: { location: { index }, text: `${newParagraph ? '\n' : ''}${converted.text}` } },
    {
      updateParagraphStyle: {
        range: all,
        paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
        fields: 'namedStyleType'
      }
    },
    { deleteParagraphBullets: { range: all } },
    {
      updateTextStyle: { range: all, textStyle: {}, fields: 'bold,italic,link,weightedFontFamily' }
    }
  ]
  for (const paragraph of converted.paragraphs) {
    if (paragraph.heading) {
      requests.push({
        updateParagraphStyle: {
          range: range(paragraph),
          paragraphStyle: { namedStyleType: `HEADING_${paragraph.heading}` },
          fields: 'namedStyleType'
        }
      })
    }
  }
  for (const span of converted.spans.filter((entry) => entry.end > entry.start)) {
    const style = span.bold
      ? { textStyle: { bold: true }, fields: 'bold' }
      : span.italic
        ? { textStyle: { italic: true }, fields: 'italic' }
        : span.link
          ? { textStyle: { link: { url: span.link } }, fields: 'link' }
          : {
              textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
              fields: 'weightedFontFamily'
            }
    requests.push({ updateTextStyle: { range: range(span), ...style } })
  }
  // Runs of list items become one list each; last first, since each removes its leading tabs.
  const lists: { start: number; end: number; list: 'bullet' | 'numbered' }[] = []
  for (const paragraph of converted.paragraphs) {
    const previous = lists.at(-1)
    if (!paragraph.list) {
      continue
    }
    if (previous && previous.list === paragraph.list && previous.end + 1 === paragraph.start) {
      previous.end = paragraph.end
    } else {
      lists.push({ start: paragraph.start, end: paragraph.end, list: paragraph.list })
    }
  }
  for (const list of lists.toReversed()) {
    requests.push({
      createParagraphBullets: {
        range: range(list),
        bulletPreset:
          list.list === 'numbered' ? 'NUMBERED_DECIMAL_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE'
      }
    })
  }
  return requests
}
