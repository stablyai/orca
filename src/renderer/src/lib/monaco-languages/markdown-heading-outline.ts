export type MarkdownHeadingSection = {
  level: number
  title: string
  /** 1-based line of the heading text; a setext heading starts on its text line. */
  startLine: number
  /** 1-based last line of the section's own heading line(s). */
  headingEndLine: number
  /** 1-based last line before the next heading of the same or a higher level. */
  endLine: number
  children: MarkdownHeadingSection[]
}

// Why: bounds the heading regexes' backtracking on pathological lines; real headings are far shorter.
const MAX_HEADING_LINE_LENGTH = 1000
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/
// Backtick fence info strings cannot contain backticks (CommonMark §4.5), so ```x``` is inline.
const FENCE_OPEN = /^(?:( {0,3}(?:[-+*]|\d{1,9}[.)]))([ \t]{1,4})| {0,3})(`{3,}(?![^`]*`)|~{3,})/
const LIST_MARKER = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/
// Outside a list, an ordered item can interrupt a paragraph only at 1 (CommonMark §5.2).
const LATER_ORDERED_ITEM = /^ {0,3}(?!0*1[.)])\d{1,9}[.)](?:[ \t]|$)/
const FRONT_MATTER_FENCE = /^(---|\+\+\+)[ \t]*$/
// HTML blocks that continue across blank lines until their closer (CommonMark §4.6).
const HTML_COMMENT_OPEN = /^ {0,3}<!--/
const HTML_COMMENT_CLOSE = /-->/
// Mixed case (<Script>) is a JSX component, not raw HTML.
const RAW_HTML_OPEN = /^ {0,3}<(pre|script|style|textarea|PRE|SCRIPT|STYLE|TEXTAREA)(?=[ \t>]|$)/
const RAW_HTML_CLOSE = /<\/(?:pre|script|style|textarea)>/i
// Rest of a self-closing tag; the slash in <script src=a/> belongs to the value. The repeat limit bounds backtracking memory.
const SELF_CLOSING_TAG_REST = /^(?:=>|"[^"]*"|'[^']*'|[^<>"']){0,10000}\/>(?<!=\s*[^\s"'{}<>]*\/>)/
// Why: collecting a whole raw block just to inspect its opening tag doubles the scan time.
const MAX_OPENING_TAG_LENGTH = 100_000
// Lines that cannot be a setext heading's text: they open their own block.
const NON_PARAGRAPH_START = /^ {0,3}(?:[-+*>|]|\d{1,9}[.)]|#{1,6}(?:[ \t]|$)|<)|^(?: {4}|\t)/
// "1.2.3" and "**Bold**" only look like list markers; they are text only when unindented at a block start.
const MARKER_LIKE_TEXT = /^(?:\d{1,9}[.)]|\*{1,3})[^ \t*]/

function indentColumn(line: string, column = 0): number {
  for (const char of line) {
    if (char !== ' ' && char !== '\t') {
      break
    }
    column += char === '\t' ? 4 - (column % 4) : 1
  }
  return column
}

// Why: the fence of a list item is indented, and there a tab before the closer can be the item's own indent.
function isFenceClose(
  line: string,
  fence: string,
  isFenceIndented: boolean,
  indentInItem?: number
): boolean {
  const trimmed = line.trimStart()
  const indent = indentInItem ?? line.length - trimmed.length
  if (indent > 3 || !trimmed.startsWith(fence)) {
    return false
  }
  if (!isFenceIndented && !line.startsWith(' '.repeat(indent))) {
    return false
  }
  const run = trimmed.match(fence[0] === '`' ? /^`+/ : /^~+/)?.[0] ?? ''
  return run.length >= fence.length && trimmed.slice(run.length).trim() === ''
}

function frontMatterEnd(lines: readonly string[]): number {
  const open = lines[0]?.match(FRONT_MATTER_FENCE)?.[1]
  if (!open) {
    return 0
  }
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index].trimEnd()
    if (line === open || (open === '---' && line === '...')) {
      return index + 1
    }
  }
  return 0
}

// Why: self-closing JSX (<script src="a" />) and half-typed tags have no closer and must not hide the rest of the file.
function isRawHtmlClosed(lines: readonly string[], index: number, open: RegExpMatchArray): boolean {
  const sameTag = new RegExp(`<(?:(/)${open[1]}>|${open[1]}(?=[ \\t>/]|$))`)
  let rest = lines[index].slice(open[0].length)
  let beforeTag = ''
  for (let next = index + 1; ; next += 1) {
    const tag = rest.match(sameTag)
    if (tag) {
      // A closer after a self-closing tag is example text, such as inside a code fence.
      if (beforeTag.length < MAX_OPENING_TAG_LENGTH) {
        beforeTag += rest.slice(0, tag.index)
      }
      return tag[1] !== undefined && !SELF_CLOSING_TAG_REST.test(beforeTag)
    }
    if (next >= lines.length) {
      return false
    }
    if (beforeTag.length < MAX_OPENING_TAG_LENGTH) {
      beforeTag += `${rest}\n`
    }
    rest = lines[next]
  }
}

function htmlBlockCloser(lines: readonly string[], index: number): RegExp | null {
  if (HTML_COMMENT_OPEN.test(lines[index])) {
    return HTML_COMMENT_CLOSE
  }
  const open = lines[index].match(RAW_HTML_OPEN)
  return open && isRawHtmlClosed(lines, index, open) ? RAW_HTML_CLOSE : null
}

type FlatHeading = Omit<MarkdownHeadingSection, 'endLine' | 'children'>

function startsBlock(
  lines: readonly string[],
  index: number,
  firstLine: number,
  headings: readonly FlatHeading[]
): boolean {
  return (
    index === firstLine ||
    lines[index - 1].trim() === '' ||
    headings.at(-1)?.headingEndLine === index
  )
}

// Why: a line scan keeps sticky scroll cheap on every edit; a full remark parse would block typing in large files.
function scanHeadings(lines: readonly string[]): FlatHeading[] {
  const headings: FlatHeading[] = []
  let fence: string | null = null
  let isFenceIndented = false
  let listColumn = 0
  let inList = false
  let htmlBlockClose: RegExp | null = null
  let previousIsParagraph = false
  const firstLine = frontMatterEnd(lines)
  for (let index = firstLine; index < lines.length; index += 1) {
    const line = lines[index]
    if (fence) {
      const indent = listColumn ? indentColumn(line) - listColumn : undefined
      // A nonblank line outside the item ends its code block and may itself be a heading.
      if (indent === undefined || indent >= 0 || line.trim() === '') {
        if (isFenceClose(line, fence, isFenceIndented, indent)) {
          fence = null
        }
        continue
      }
      fence = null
    }
    htmlBlockClose ??= htmlBlockCloser(lines, index)
    if (htmlBlockClose) {
      if (htmlBlockClose.test(line)) {
        htmlBlockClose = null
      }
      previousIsParagraph = false
      continue
    }
    if (previousIsParagraph && !inList && LATER_ORDERED_ITEM.test(line)) {
      continue
    }
    if (line.length > MAX_HEADING_LINE_LENGTH) {
      inList ||= LIST_MARKER.test(line)
      previousIsParagraph = true
      continue
    }
    const fenceOpen = line.match(FENCE_OPEN)
    if (fenceOpen) {
      const [, marker, gap, run] = fenceOpen
      listColumn = marker ? indentColumn(gap, marker.length) : 0
      inList ||= marker !== undefined
      if (!marker || listColumn - marker.length <= 4) {
        fence = run
        isFenceIndented = listColumn > 0 || line.startsWith(' ')
      }
      previousIsParagraph = false
      continue
    }
    const atx = line.match(ATX_HEADING)
    if (atx) {
      headings.push({
        level: atx[1].length,
        title: (atx[2] ?? '').trim(),
        startLine: index + 1,
        headingEndLine: index + 1
      })
      previousIsParagraph = false
      continue
    }
    const underline = line.match(SETEXT_UNDERLINE)?.[1]
    if (underline && previousIsParagraph) {
      headings.push({
        level: underline[0] === '=' ? 1 : 2,
        title: lines[index - 1].trim(),
        startLine: index,
        headingEndLine: index + 1
      })
      previousIsParagraph = false
      continue
    }
    if (NON_PARAGRAPH_START.test(line)) {
      inList ||= LIST_MARKER.test(line)
      previousIsParagraph =
        MARKER_LIKE_TEXT.test(line) && startsBlock(lines, index, firstLine, headings)
    } else {
      previousIsParagraph = line.trim() !== ''
    }
    // Unindented text ends the list unless it directly continues an item's paragraph.
    if (inList && previousIsParagraph && !line.startsWith(' ')) {
      inList = !startsBlock(lines, index, firstLine, headings)
    }
  }
  return headings
}

/** Heading sections nested by level, each spanning until the next heading of the same or a higher level. */
export function buildMarkdownHeadingSections(lines: readonly string[]): MarkdownHeadingSection[] {
  const roots: MarkdownHeadingSection[] = []
  const open: MarkdownHeadingSection[] = []
  for (const heading of scanHeadings(lines)) {
    for (let last = open.at(-1); last && last.level >= heading.level; last = open.at(-1)) {
      last.endLine = heading.startLine - 1
      open.pop()
    }
    const section: MarkdownHeadingSection = { ...heading, endLine: lines.length, children: [] }
    ;(open.at(-1)?.children ?? roots).push(section)
    open.push(section)
  }
  return roots
}
