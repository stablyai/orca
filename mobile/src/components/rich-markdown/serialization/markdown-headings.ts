import { escapeParagraphLines } from './markdown-paragraph-escape'
import { renderInline } from './markdown-inline-render'
import { HEADING_LINE, SETEXT_UNDERLINE } from './markdown-list-parse'

// `## Title ##`: the last run is not part of the title. Scanned from the end, so long runs stay linear.
function closingHashes(title: string): string {
  let hashes = title.length
  while (title[hashes - 1] === '#') {
    hashes--
  }
  let start = hashes
  while (title[start - 1] === ' ' || title[start - 1] === '\t') {
    start--
  }
  return start < hashes && hashes < title.length ? title.slice(start) : ''
}

const tagForUnderline = (line: string) => (line.includes('=') ? 'h1' : 'h2')

export function readHeading(
  lines: string[],
  start: number,
  length: number | undefined
): { html: string; end: number } | null {
  const end = start + (length ?? 0)
  const underline = lines[end - 1] ?? ''
  if (end > start && SETEXT_UNDERLINE.test(underline)) {
    const tag = tagForUnderline(underline)
    const title = renderInline(lines.slice(start, end - 1).join('\n')).replace(/\n/g, '<br />')
    const tight = lines[end]?.trim() ? ' data-setext-tight=""' : ''
    return { html: `<${tag} data-setext="${underline}"${tight}>${title}</${tag}>`, end }
  }
  const heading = lines[start]?.match(HEADING_LINE)
  if (!heading || !heading[2]!.trim()) {
    return null
  }
  const level = heading[1]!.length
  const title = heading[2]!.trim()
  const closing = closingHashes(title)
  const attr = closing ? ` data-closing-hashes="${closing}"` : ''
  const text = renderInline(title.slice(0, title.length - closing.length))
  return { html: `<h${level}${attr}>${text}</h${level}>`, end: start + 1 }
}

export function headingMarkdown(node: Element, title: string): string {
  const tag = node.tagName.toLowerCase()
  const underline = node.getAttribute('data-setext') ?? ''
  if (
    SETEXT_UNDERLINE.test(underline) &&
    tag === tagForUnderline(underline) &&
    title.split('\n').every((line) => line.trim())
  ) {
    return `${escapeParagraphLines(title, true)}\n${underline}`
  }
  return atxHeading(node, title)
}

export function atxHeading(node: Element, title: string): string {
  const closing = node.getAttribute('data-closing-hashes') ?? ''
  // A title that itself ends in ` #` would lose it to the closing run.
  const text = title.trim().replace(/([ \t]#*)#$/, '$1&#35;')
  return `${'#'.repeat(Number(node.tagName.slice(1)))} ${text}${/^[ \t]+#+$/.test(closing) ? closing : ''}`
}

// The literal quote fallback can turn a heading into paragraph text to preserve a nearby block's spacing.
export function literalCorruptsHeading(html: string, fallback: string): boolean {
  return (
    html.includes(' data-setext=') && /^(?:> )+ {0,3}(?:&#61;=*|&#45;-*)[ \t]*$/m.test(fallback)
  )
}
