import { escapeFenceLikeLine, openingFence } from './markdown-code-fence'
import { protectWithOffsets, scanInlineCodeSpans } from './markdown-block-code-spans'
import {
  HTML_BLOCK_OPEN,
  SETEXT_UNDERLINE,
  isBlockStart,
  isThematicBreak,
  leadingIndentWidth
} from './markdown-list-parse'
import { createQuoteEscaper, takeWindow } from './markdown-quote-escape'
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
  const at = line.match(/^\s*/)?.[0].length ?? 0
  return at < line.length
    ? [`${line.slice(0, at)}&#${line.charCodeAt(at)};${line.slice(at + 1)}`, at]
    : [line, -1]
}

// Encodes fence-like lines (always) and block/table starts (outside blockquotes) so paragraph text stays a paragraph.
function escapeParagraphSegment(
  markdown: string,
  escapeBlockStarts: boolean,
  initialOffsets: number[] = [],
  sweepAllBackticks = false,
  item?: {
    skipFirstBacktick: boolean
    escapeBareMarkers: boolean
    escapeFirstLine: boolean
    wrapOffset?: () => number
  },
  overrideSafeOpeners?: Set<number>,
  continuesItem?: (line: number) => boolean
): [string, number[]] {
  const allowLineBreaks = Boolean(item)
  let current = markdown
  let prevOffsets = initialOffsets
  // Repeat if encoding a code span's closing backtick exposes a new backtick fence line.
  for (let pass = 0; pass < 4; pass++) {
    const tokens = current.split(/(\r\n?|\n)/)
    const sweep = sweepAllBackticks || pass === 3
    const safeOpeners = sweep
      ? pass === 0 && overrideSafeOpeners
        ? overrideSafeOpeners
        : sameLineCodeOpeners(current, prevOffsets, allowLineBreaks)
      : undefined
    const entityOffsets: number[] = []
    let lineOffset = 0
    let oldLineOffset = 0
    let pi = 0
    let addedNew = false
    let tableEscapedNext = false
    let previousLine = ''
    const quote = !escapeBlockStarts && !allowLineBreaks ? createQuoteEscaper() : null
    for (let i = 0; i < tokens.length; i += 2) {
      const origLine = tokens[i]!
      let line = origLine
      let localOffset = -1
      const listCont = allowLineBreaks && (i > 0 || Boolean(item?.escapeFirstLine))
      const nextLine = tokens[i + 2]
      if (tableEscapedNext) {
        ;[line, localOffset] = escapeLineStart(line)
        tableEscapedNext = false
      } else {
        const skipBacktick = i === 0 && Boolean(item?.skipFirstBacktick)
        const trimmed = line.trimStart()
        const trimLen = line.length - trimmed.length
        const listLine = listCont ? trimmed.trimEnd() : line
        let [fenceEscaped, fenceOffset] =
          skipBacktick && openingFence(line)?.fence[0] === '`'
            ? [line, -1]
            : escapeFenceLikeLine(line, sweep && !skipBacktick, safeOpeners, oldLineOffset)
        if (fenceOffset === -1 && listCont && trimLen > 0) {
          const [e, o] = escapeFenceLikeLine(trimmed, sweep, safeOpeners, oldLineOffset + trimLen)
          if (o !== -1) {
            ;[fenceEscaped, fenceOffset] = [line.slice(0, trimLen) + e, trimLen + o]
          }
        }
        if (fenceOffset !== -1) {
          ;[line, localOffset] = [fenceEscaped, fenceOffset]
        } else if (
          pass === 0 &&
          i > 0 &&
          SETEXT_UNDERLINE.test(line) &&
          (!quote || !isBlockStart(previousLine.trimStart()))
        ) {
          ;[line, localOffset] = escapeLineStart(line)
        } else if (quote) {
          ;[line, localOffset] = quote.escape(
            line,
            pass,
            sweep,
            safeOpeners,
            oldLineOffset,
            continuesItem?.(i / 2)
          )
        } else if (
          pass === 0 &&
          (escapeBlockStarts || listCont) &&
          (isBlockStart(listCont ? trimmed : line, !item && Boolean(previousLine.trim())) ||
            (listCont && isBlockStart(listLine)) ||
            (Boolean(item?.escapeBareMarkers) && /^(?:[-*+]|\d+[.)])$/.test(listLine)) ||
            // Left of the item's text, an HTML line would end the item.
            (item?.wrapOffset &&
              HTML_BLOCK_OPEN.test(listLine) &&
              leadingIndentWidth(line) + item.wrapOffset() < 0))
        ) {
          const ch = isThematicBreak(listCont ? listLine : line) ? trimmed[0]! : ''
          if (ch === '*' || ch === '_') {
            // Encode every `*`/`_` on the line so no remaining `**`/`__` can close an open delimiter from another line.
            localOffset = line.indexOf(ch)
            line = line.replaceAll(ch, ch === '*' ? '&#42;' : '&#95;')
          } else {
            ;[line, localOffset] = escapeLineStart(line)
          }
        }
      }
      if (quote && pass === 0) {
        quote.track(line, nextLine)
      }
      const delta = lineOffset - oldLineOffset
      const lineGrowth = line.length - origLine.length
      if (localOffset !== -1) {
        while (pi < prevOffsets.length && prevOffsets[pi]! < oldLineOffset + localOffset) {
          entityOffsets.push(prevOffsets[pi++]! + delta)
        }
        entityOffsets.push(lineOffset + localOffset)
        addedNew = true
      }
      while (pi < prevOffsets.length && prevOffsets[pi]! < oldLineOffset + origLine.length) {
        entityOffsets.push(prevOffsets[pi++]! + delta + lineGrowth)
      }
      tokens[i] = line
      previousLine = origLine
      tableEscapedNext =
        pass === 0 &&
        (escapeBlockStarts || listCont) &&
        nextLine !== undefined &&
        isTableSeparator(line, nextLine)
      const sepLen = tokens[i + 1]?.length ?? 0
      lineOffset += line.length + sepLen
      oldLineOffset += origLine.length + sepLen
    }
    if (!addedNew && (pass > 0 || prevOffsets.length === 0)) {
      return [current, prevOffsets]
    }
    const joined = tokens.join('')
    const [next, nextOffsets] = protectWithOffsets(
      joined,
      entityOffsets,
      allowLineBreaks,
      false,
      quote && entityOffsets.length > 0 ? 'line-safe' : 'offsets'
    )
    if (next === joined) {
      return [joined, nextOffsets]
    }
    current = next
    prevOffsets = nextOffsets
  }
  return current.includes('`')
    ? protectWithOffsets(current, prevOffsets, allowLineBreaks, false, 'line-safe')
    : [current, prevOffsets]
}

// `skipFirstBacktick` leaves a task checkbox's first line untouched, since the reader never opens a fence there.
export function escapeFenceLikeLines(
  markdown: string,
  skipFirstBacktick = false,
  escapeBareMarkers = false,
  escapeFirstLine = false,
  wrapOffset?: () => number
): string {
  if (!escapeFirstLine && !/~~~|```|[\r\n]/.test(markdown)) {
    return markdown
  }
  return escapeParagraphSegment(markdown, false, [], false, {
    skipFirstBacktick,
    escapeBareMarkers,
    escapeFirstLine,
    wrapOffset
  })[0]
}

// Run per non-blank segment because `markdownToHtml` splits paragraphs at blank lines (`!line.trim()`).
// Inside blockquotes (`!escapeBlockStarts`), also guard inserted entities across blank lines for `quoteMarkup`'s literal fallback.
export function escapeParagraphLines(
  markdown: string,
  escapeBlockStarts: boolean,
  initialOffsets: number[] = [],
  itemLines?: Set<number> | null
): string {
  if (!markdown) {
    return markdown
  }
  let current = markdown
  let prevOffsets = initialOffsets
  for (let pass = 0; pass < 4; pass++) {
    const tokens = current.split(/(\r\n?|\n)/)
    let out = ''
    let segStart = 0
    let srcPos = 0
    let segSrcStart = 0
    const prevState = { i: 0 }
    const openerState = { i: 0 }
    const wholeOffsets: number[] = []
    const wholeOpeners =
      pass === 3 && !escapeBlockStarts
        ? Array.from(sameLineCodeOpeners(current, prevOffsets, false))
        : null
    const appendSegment = (slice: string, sliceStart: number) => {
      const end = sliceStart + slice.length
      const openers = wholeOpeners
        ? new Set(takeWindow(wholeOpeners, openerState, sliceStart, end))
        : undefined
      const base = out.length
      const firstLine = segStart / 2
      const [seg, offsets] = escapeParagraphSegment(
        slice,
        escapeBlockStarts,
        takeWindow(prevOffsets, prevState, sliceStart, end),
        pass === 3,
        undefined,
        openers,
        (line) => itemLines?.has(firstLine + line) ?? false
      )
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
      return escapeParagraphSegment(
        current,
        escapeBlockStarts,
        prevOffsets,
        pass === 3,
        undefined,
        undefined,
        (line) => itemLines?.has(line) ?? false
      )[0]
    }
    if (segStart < tokens.length) {
      appendSegment(tokens.slice(segStart).join(''), segSrcStart)
    }
    if (escapeBlockStarts || wholeOffsets.length === 0 || !out.includes('`')) {
      return out
    }
    const [lineSafe, lineOffsets] = protectWithOffsets(out, wholeOffsets, false, false, 'line-safe')
    if (lineSafe === out) {
      return out
    }
    current = lineSafe
    prevOffsets = lineOffsets
  }
  return current.includes('`')
    ? protectWithOffsets(current, prevOffsets, false, false, 'line-safe')[0]
    : current
}
