import {
  findMarkdownLineEnd,
  forEachMarkdownLine,
  getMarkdownFenceRanges,
  isInsideMarkdownFenceRange
} from '../../../../../../shared/markdown/markdown-fence-scanner'

// As in CommonMark, a tag or comment that starts before a backtick owns it.
const HTML_TOKEN = /<!--.*?-->|<\/?[A-Za-z][\w.:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*?)?\/?>/y

/**
 * `markdown` with the text of fenced blocks and code spans blanked, offsets unchanged, so tag checks
 * only see real markup. A span must close on its own line: hiding real HTML would lose it on save.
 */
export function maskMarkdownCode(markdown: string): string {
  if (!markdown.includes('`') && !markdown.includes('~~~')) {
    return markdown
  }
  const chars = markdown.split('')
  const blank = (start: number, end: number): void => {
    for (let index = start; index < end; index++) {
      if (chars[index] !== '\n' && chars[index] !== '\r') {
        chars[index] = 'x'
      }
    }
  }
  const fences = getMarkdownFenceRanges(markdown)
  for (const [start, end] of fences) {
    blank(start, end)
  }
  forEachMarkdownLine(markdown, (lineStart) => {
    if (!isInsideMarkdownFenceRange(lineStart, fences)) {
      blankCodeSpans(markdown, lineStart, findMarkdownLineEnd(markdown, lineStart), blank)
    }
  })
  return chars.join('')
}

function blankCodeSpans(
  markdown: string,
  start: number,
  end: number,
  blank: (start: number, end: number) => void
): void {
  const line = markdown.slice(start, end)
  let index = 0
  while (index < line.length) {
    HTML_TOKEN.lastIndex = index
    if (line[index] === '\\') {
      index += 2
    } else if (line[index] === '<' && HTML_TOKEN.test(line)) {
      index = HTML_TOKEN.lastIndex
    } else if (line[index] === '`') {
      const run = /`+/y
      run.lastIndex = index
      const length = run.exec(line)?.[0].length ?? 1
      // The closer is a run of exactly the opener's length.
      const closer = new RegExp(`(?<!\`)\`{${length}}(?!\`)`, 'g')
      closer.lastIndex = index + length
      const found = closer.exec(line)
      if (found) {
        blank(start + index, start + found.index + length)
        index = found.index + length
      } else {
        index += length
      }
    } else {
      index += 1
    }
  }
}

/** Replaces `pattern` matches that are not inside code. */
export function replaceOutsideMarkdownCode(
  markdown: string,
  pattern: RegExp,
  replacement: string
): string {
  let result = ''
  let copied = 0
  for (const match of maskMarkdownCode(markdown).matchAll(pattern)) {
    result += markdown.slice(copied, match.index) + replacement
    copied = match.index + match[0].length
  }
  return result + markdown.slice(copied)
}
