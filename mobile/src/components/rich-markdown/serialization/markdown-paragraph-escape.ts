import { escapeFenceLikeLine, openingFence } from './markdown-code-fence'
import { protectWithOffsets, scanInlineCodeSpans } from './markdown-block-code-spans'
import { isBlockStart, isThematicBreak } from './markdown-list-parse'
import { isTableSeparator } from './markdown-table-rows'

function sameLineCodeOpeners(
  text: string,
  offsets: number[],
  allowLineBreaks: boolean
): Set<number> {
  const openers = new Set<number>()
  let oi = 0
  scanInlineCodeSpans(text, allowLineBreaks, (start, end) => {
    while (oi < offsets.length && offsets[oi]! < start) {
      oi++
    }
    if (!(oi < offsets.length && offsets[oi]! < end) && !/[\r\n]/.test(text.slice(start, end))) {
      openers.add(start)
    }
  })
  return openers
}

function escapeLineStart(line: string): [string, number] {
  const lead = line.match(/^\s*/)?.[0] ?? ''
  const rest = line.slice(lead.length)
  if (!rest) {
    return [line, -1]
  }
  return [`${lead}&#${rest.charCodeAt(0)};${rest.slice(1)}`, lead.length]
}

// Encodes fence-like lines (always) and block/table starts (outside blockquotes) so paragraph text stays a paragraph.
function escapeParagraphSegment(
  markdown: string,
  escapeBlockStarts: boolean,
  initialOffsets: number[] = [],
  sweepAllBackticks = false,
  allowLineBreaks = false,
  skipFirstBacktick = false
): [string, number[]] {
  let current = markdown
  let prevOffsets = initialOffsets
  // Repeat if encoding a code span's closing backtick exposes a new backtick fence line.
  for (let pass = 0; pass < 4; pass++) {
    const tokens = current.split(/(\r\n?|\n)/)
    const sweep = sweepAllBackticks || pass === 3
    const safeOpeners = sweep
      ? sameLineCodeOpeners(current, prevOffsets, allowLineBreaks)
      : undefined
    const entityOffsets: number[] = []
    let lineOffset = 0
    let oldLineOffset = 0
    let pi = 0
    let addedNew = false
    let tableEscapedNext = false
    for (let i = 0; i < tokens.length; i += 2) {
      const origLine = tokens[i]!
      let line = origLine
      let localOffset = -1
      if (tableEscapedNext) {
        ;[line, localOffset] = escapeLineStart(line)
        tableEscapedNext = false
      } else {
        const skipBacktick = i === 0 && skipFirstBacktick
        const [fenceEscaped, fenceOffset] =
          skipBacktick && openingFence(line)?.fence[0] === '`'
            ? [line, -1]
            : escapeFenceLikeLine(line, sweep && !skipBacktick, safeOpeners, oldLineOffset)
        if (fenceOffset !== -1) {
          line = fenceEscaped
          localOffset = fenceOffset
        } else if (!escapeBlockStarts && !allowLineBreaks) {
          // Inside blockquotes, list/quote prefixes before a fence still open `<pre>` and bypass `quoteMarkup`'s fallback.
          const prefix = line.match(
            /^(?: {0,3}>\s?|\s*(?:[-*+]|\d+[.)])[^\S\r\n\u2028\u2029]+(?!\[[ xX]\][^\S\r\n\u2028\u2029]))+/
          )?.[0]
          if (prefix) {
            const [innerEscaped, innerOffset] = escapeFenceLikeLine(
              line.slice(prefix.length),
              sweep,
              safeOpeners,
              oldLineOffset + prefix.length
            )
            if (innerOffset !== -1) {
              line = prefix + innerEscaped
              localOffset = prefix.length + innerOffset
            }
          }
        } else if (pass === 0 && escapeBlockStarts && isBlockStart(line)) {
          const ch = isThematicBreak(line) ? line.trimStart()[0]! : ''
          if (ch === '*' || ch === '_') {
            // Encode every `*`/`_` on the line so no remaining `**`/`__` can close an open delimiter from another line.
            localOffset = line.indexOf(ch)
            line = line.replaceAll(ch, ch === '*' ? '&#42;' : '&#95;')
          } else {
            ;[line, localOffset] = escapeLineStart(line)
          }
        }
      }
      const delta = lineOffset - oldLineOffset
      const lineGrowth = line.length - origLine.length
      const oldLineEnd = oldLineOffset + origLine.length
      if (localOffset !== -1) {
        while (pi < prevOffsets.length && prevOffsets[pi]! < oldLineOffset + localOffset) {
          entityOffsets.push(prevOffsets[pi]! + delta)
          pi++
        }
        entityOffsets.push(lineOffset + localOffset)
        addedNew = true
      }
      while (pi < prevOffsets.length && prevOffsets[pi]! < oldLineEnd) {
        entityOffsets.push(prevOffsets[pi]! + delta + lineGrowth)
        pi++
      }
      tokens[i] = line
      const nextLine = tokens[i + 2]
      if (
        pass === 0 &&
        escapeBlockStarts &&
        nextLine !== undefined &&
        isTableSeparator(line, nextLine)
      ) {
        tableEscapedNext = true
      }
      const sepLen = tokens[i + 1]?.length ?? 0
      lineOffset += line.length + sepLen
      oldLineOffset += origLine.length + sepLen
    }
    if (!addedNew && (pass > 0 || prevOffsets.length === 0)) {
      return [current, prevOffsets]
    }
    const joined = tokens.join('')
    const [next, nextOffsets] = protectWithOffsets(joined, entityOffsets, allowLineBreaks, false)
    if (next === joined) {
      return [joined, nextOffsets]
    }
    current = next
    prevOffsets = nextOffsets
  }
  return [current, prevOffsets]
}

// `skipFirstBacktick` leaves a task checkbox's first line untouched, since the reader never opens a fence there.
export function escapeFenceLikeLines(markdown: string, skipFirstBacktick = false): string {
  if (!markdown.includes('~~~') && !markdown.includes('```')) {
    return markdown
  }
  return escapeParagraphSegment(markdown, false, [], false, true, skipFirstBacktick)[0]
}

// Run per non-blank segment because `markdownToHtml` splits paragraphs at blank lines (`!line.trim()`).
// Inside blockquotes (`!escapeBlockStarts`), also guard inserted entities across blank lines for `quoteMarkup`'s literal fallback.
export function escapeParagraphLinesWithOffsets(
  markdown: string,
  escapeBlockStarts: boolean
): [string, number[]] {
  if (!markdown) {
    return [markdown, []]
  }
  let current = markdown
  let prevOffsets: number[] = []
  for (let pass = 0; pass < 4; pass++) {
    const tokens = current.split(/(\r\n?|\n)/)
    let out = ''
    let segStart = 0
    let srcPos = 0
    let segSrcStart = 0
    let pi = 0
    const wholeOffsets: number[] = []
    const appendSegment = (slice: string, sliceStart: number) => {
      const localPrev: number[] = []
      while (pi < prevOffsets.length && prevOffsets[pi]! < sliceStart) {
        pi++
      }
      while (pi < prevOffsets.length && prevOffsets[pi]! < sliceStart + slice.length) {
        localPrev.push(prevOffsets[pi]! - sliceStart)
        pi++
      }
      const base = out.length
      const [seg, offsets] = escapeParagraphSegment(slice, escapeBlockStarts, localPrev, pass === 3)
      out += seg
      if (!escapeBlockStarts) {
        for (const offset of offsets) {
          wholeOffsets.push(base + offset)
        }
      }
    }
    for (let i = 0; i < tokens.length; i += 2) {
      const tok = tokens[i]!
      const sep = tokens[i + 1] ?? ''
      if (!tok.trim()) {
        if (i > segStart) {
          const prevSep = tokens[i - 1]!
          appendSegment(tokens.slice(segStart, i - 1).join(''), segSrcStart)
          out += prevSep
        }
        out += tok + sep
        segStart = i + 2
        segSrcStart = srcPos + tok.length + sep.length
      }
      srcPos += tok.length + sep.length
    }
    if (segStart === 0) {
      return escapeParagraphSegment(current, escapeBlockStarts, prevOffsets, pass === 3)
    }
    if (segStart < tokens.length) {
      appendSegment(tokens.slice(segStart).join(''), segSrcStart)
    }
    if (escapeBlockStarts || wholeOffsets.length === 0 || !out.includes('`')) {
      return [out, wholeOffsets]
    }
    const [protectedWhole, nextOffsets] = protectWithOffsets(out, wholeOffsets, false, false)
    if (protectedWhole === out) {
      return [out, nextOffsets]
    }
    current = protectedWhole
    prevOffsets = nextOffsets
  }
  return [current, prevOffsets]
}

// True when a paragraph inside a blockquote has a blank line or unescaped block/table start that can trigger `quoteMarkup`'s literal fallback.
export function hasQuoteLiteralTrigger(markdown: string): boolean {
  const lines = markdown.split(/\r\n?|\n/)
  return lines.some(
    (line, i) =>
      !line.trim() ||
      isBlockStart(line) ||
      (i + 1 < lines.length && isTableSeparator(line, lines[i + 1]!))
  )
}

// Protects inserted fence entities across non-<pre> blocks of a blockquote in case `quoteMarkup` falls back to `literal`.
// Encodes only unmatched backticks per line so genuine closed `<code>` spans inside paragraphs and list items stay intact.
export function protectQuoteRun(blocks: [string, number[]][]): string[] {
  const wholeOffsets: number[] = []
  let pos = 0
  for (const [text, offsets] of blocks) {
    for (const offset of offsets) {
      wholeOffsets.push(pos + offset)
    }
    pos += text.length + 2
  }
  const texts = blocks.map(([text]) => text)
  const joined = wholeOffsets.length > 0 ? texts.join('\n\n') : ''
  if (
    !joined.includes('`') ||
    protectWithOffsets(joined, wholeOffsets, false, false)[0] === joined
  ) {
    return texts
  }
  return texts.map((text) =>
    text.includes('`')
      ? text
          .split('\n')
          .map((line) => protectWithOffsets(line, [], false, false, true)[0])
          .join('\n')
      : text
  )
}

// Finds `&#96;` / `&#126;` entity offsets outside same-line closed code spans in list or mixed blocks inside a blockquote.
export function unshieldedFenceEntityOffsets(text: string): number[] {
  if (!text.includes('&#96;') && !text.includes('&#126;')) {
    return []
  }
  const offsets: number[] = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    if (line.includes('&#96;') || line.includes('&#126;')) {
      const shielded: [number, number][] = []
      scanInlineCodeSpans(line, false, (start, end) => shielded.push([start, end]))
      let si = 0
      for (let i = 0; i < line.length;) {
        while (si < shielded.length && shielded[si]![1] <= i) {
          si++
        }
        if (si < shielded.length && i >= shielded[si]![0]) {
          i = shielded[si]![1]
        } else if (line.startsWith('&#96;', i) || line.startsWith('&#126;', i)) {
          offsets.push(lineStart + i)
          i += line.charCodeAt(i + 2) === 57 ? 5 : 6
        } else {
          i++
        }
      }
    }
    lineStart += line.length + 1
  }
  return offsets
}
