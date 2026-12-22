import { renderInline } from './markdown-inline-render'
import { noteBlocks } from './markdown-lazy-quote-lines'
import { HEADING_LINE } from './markdown-list-parse'

// Keeps a heading's `===` or `---` line as written, so an edit elsewhere leaves it alone.
const UNDERLINE_ATTRIBUTE = 'data-underline'

/** Finds the line count of the underlined (setext) heading CommonMark starts at a line, if any. */
export function underlinedHeadings(
  markdown: string
): (line: number, quoteDepth: number) => number | undefined {
  const lineCounts = new Map<string, number>()
  if (/^[ \t>]*(?:=+|-+)[ \t]*$/m.test(markdown)) {
    for (const { type, markup, map, level } of noteBlocks.parse(markdown, {})) {
      if (type === 'heading_open' && map && !markup.startsWith('#')) {
        lineCounts.set(`${map[0]}:${level}`, map[1] - map[0])
      }
    }
  }
  return (line, quoteDepth) => lineCounts.get(`${line}:${quoteDepth}`)
}

/** The heading at `start`: a `#` line, or `underlinedLines` lines that end in their underline. */
export function readHeading(
  lines: readonly string[],
  start: number,
  underlinedLines: number | undefined
): { html: string; end: number } | null {
  if (underlinedLines) {
    const end = start + underlinedLines
    const underline = (lines[end - 1] ?? '').trim()
    const tag = underline.startsWith('=') ? 'h1' : 'h2'
    const source = lines.slice(start, end - 1).join('\n')
    const title = renderInline(source.trim())
    return { html: `<${tag} ${UNDERLINE_ATTRIBUTE}="${underline}">${title}</${tag}>`, end }
  }
  const heading = lines[start]?.match(HEADING_LINE)
  const title = heading?.[2]?.trim()
  if (!heading || !title) {
    return null
  }
  const tag = `h${heading[1]!.length}`
  return { html: `<${tag}>${renderInline(title)}</${tag}>`, end: start + 1 }
}

/** Keeps the source underline only while it still reads back as this heading; else writes `#`s. */
export function headingMarkdown(heading: Element, text: string): string {
  const underline = heading.getAttribute(UNDERLINE_ATTRIBUTE) ?? ''
  const underlined = `${text}\n${underline}`
  return heading.tagName === (underline.startsWith('=') ? 'H1' : 'H2') &&
    underlinedHeadings(underlined)(0, 0) === underlined.split('\n').length
    ? underlined
    : `${'#'.repeat(Number(heading.tagName.slice(1)))} ${text.replace(/\n/g, ' ')}`
}
