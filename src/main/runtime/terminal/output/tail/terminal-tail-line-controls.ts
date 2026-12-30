import {
  hasCanonicalNumericCsiParams,
  parseAnsiControlSequence
} from '../terminal-ansi-normalization'
import {
  isHighSurrogate,
  isLowSurrogate
} from '../../../../../shared/text/surrogate-safe-text-slice'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'
import { EMPTY_CUT_RANGES, clipCutRanges, type RetainedCutRange } from './terminal-tail-cut-ranges'

export function trimTerminalLineRight(line: string): string {
  let end = line.length
  while (end > 0) {
    const code = line.charCodeAt(end - 1)
    if (code !== 0x20 && code !== 0x09) {
      break
    }
    end -= 1
  }
  return end === line.length ? line : line.slice(0, end)
}

// A later chunk can continue the line, so keep its trailing blanks unless they would crowd out its text.
export function retainPartialLineBlanks(line: string): string {
  return line.length > MAX_TAIL_PARTIAL_CHARS ? trimTerminalLineRight(line) : line
}

// After trailing blanks the cursor is kept, so a later carriage return overwrites instead of clearing.
export function isDefaultTailCursor(partialLine: string, column: number): boolean {
  return column === partialLine.length && trimTerminalLineRight(partialLine) === partialLine
}

export function splitRetainedTerminalTailSegments(value: string): {
  completeSegments: string[]
  partialSegment: string
  completeLineCount: number
} {
  let newlineIndex = value.indexOf('\n')
  if (newlineIndex === -1) {
    return {
      completeSegments: [],
      partialSegment: value,
      completeLineCount: 0
    }
  }

  // A chunk with <= MAX_TAIL_LINES code units cannot exceed MAX_TAIL_LINES newlines; slice in one pass.
  if (value.length <= MAX_TAIL_LINES) {
    const completeSegments: string[] = []
    let segmentStart = 0
    while (newlineIndex !== -1) {
      completeSegments.push(value.slice(segmentStart, newlineIndex))
      segmentStart = newlineIndex + 1
      newlineIndex = value.indexOf('\n', segmentStart)
    }
    return {
      completeSegments,
      partialSegment: segmentStart === value.length ? '' : value.slice(segmentStart),
      completeLineCount: completeSegments.length
    }
  }

  // Larger chunks may exceed MAX_TAIL_LINES newlines: count first so dropped lines are never sliced.
  let completeLineCount = 0
  let pos = newlineIndex
  while (pos !== -1) {
    completeLineCount += 1
    pos = value.indexOf('\n', pos + 1)
  }
  const omittedCompleteCount = Math.max(0, completeLineCount - MAX_TAIL_LINES)
  let segmentStart = 0
  // Locate the retained suffix from whichever end has fewer newlines to skip.
  if (omittedCompleteCount > MAX_TAIL_LINES) {
    let end = value.length
    for (let i = 0; i <= MAX_TAIL_LINES; i++) {
      end = value.lastIndexOf('\n', end - 1)
    }
    segmentStart = end + 1
  } else if (omittedCompleteCount > 0) {
    for (let i = 0; i < omittedCompleteCount; i++) {
      segmentStart = value.indexOf('\n', segmentStart) + 1
    }
  }
  const completeSegments: string[] = []
  let nextNewline = omittedCompleteCount > 0 ? value.indexOf('\n', segmentStart) : newlineIndex
  while (nextNewline !== -1) {
    completeSegments.push(value.slice(segmentStart, nextNewline))
    segmentStart = nextNewline + 1
    nextNewline = value.indexOf('\n', segmentStart)
  }
  return {
    completeSegments,
    partialSegment: segmentStart === value.length ? '' : value.slice(segmentStart),
    completeLineCount
  }
}

// The splitter gives us a fresh array. Reuse it unless the character limit drops a prefix.
export function consumeTerminalTailCompleteSegments(segments: string[], source: string): string[] {
  // Plain rows together cannot exceed the length of the chunk they came from.
  if (
    segments.length > 1 &&
    source.length <= MAX_TAIL_CHARS &&
    !source.includes('\r') &&
    !source.includes('\u001b') &&
    !source.includes('\u0008')
  ) {
    return segments
  }
  let totalChars = 0
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const line = applyTerminalLineControls(segments[index]!).text
    segments[index] = line
    totalChars += line.length
    if (totalChars > MAX_TAIL_CHARS && index > 0) {
      return segments.slice(index)
    }
  }
  return segments
}

/** Length of a leading ESC[K / ESC[0K / ESC[1K / ESC[2K sequence at index 0, or 0 if not one. */
function leadingEraseLineSkip(value: string): number {
  if (value.charCodeAt(1) !== 0x5b) {
    return 0
  }
  const c2 = value.charCodeAt(2)
  if (c2 === 0x4b) {
    return 3
  }
  if ((c2 === 0x30 || c2 === 0x31 || c2 === 0x32) && value.charCodeAt(3) === 0x4b) {
    return 4
  }
  return 0
}

/** True when value[escIndex..] is solely a trailing ESC[K or ESC[0K (cursor-to-EOL no-op at end). */
function isTrailingEraseToLineEnd(value: string, escIndex: number): boolean {
  if (value.charCodeAt(escIndex + 1) !== 0x5b) {
    return false
  }
  const remaining = value.length - escIndex
  if (remaining === 3) {
    return value.charCodeAt(escIndex + 2) === 0x4b
  }
  if (remaining === 4) {
    return value.charCodeAt(escIndex + 2) === 0x30 && value.charCodeAt(escIndex + 3) === 0x4b
  }
  return false
}

// zsh marks output without a final newline with `%` (`#` for root), then pads until it wraps to a new row.
const ZSH_UNFINISHED_LINE_MARK = /[%#] {9,}\r \r/g

/** Turns zsh's mark into the line break it makes on screen, so the prompt does not overwrite the output. */
export function breakZshUnfinishedLines(text: string): string {
  let start = 0
  return text.replace(ZSH_UNFINISHED_LINE_MARK, (mark, offset: number) => {
    // A mark leaves the cursor at the start of a line, so only what follows the last one counts.
    const sinceLastMark = text.slice(start, offset)
    start = offset + mark.length
    const line = sinceLastMark.slice(sinceLastMark.lastIndexOf('\n') + 1)
    return applyTerminalLineControls(line).cursorColumn > 0 ? '\n' : mark
  })
}

function redrawCutRanges(
  carriageIndex: number,
  latestRedraw: string,
  ranges: readonly RetainedCutRange[] | undefined
): readonly RetainedCutRange[] {
  if (!ranges || ranges.length === 0) {
    return EMPTY_CUT_RANGES
  }
  if (carriageIndex === -1) {
    return clipCutRanges(ranges, latestRedraw.length)
  }
  const offset = carriageIndex + 1
  const shifted: RetainedCutRange[] = []
  for (const range of ranges) {
    const start = Math.max(0, range.start - offset)
    const end = Math.min(latestRedraw.length, range.end - offset)
    if (end > start) {
      shifted.push({ start, end })
    }
  }
  return shifted.length > 0 ? shifted : EMPTY_CUT_RANGES
}

function sourceIsCut(ranges: readonly RetainedCutRange[], index: number): boolean {
  for (const range of ranges) {
    if (index >= range.start && index < range.end) {
      return true
    }
  }
  return false
}

function sourceCutSurvived(
  cutActive: boolean,
  cutRanges: readonly RetainedCutRange[],
  index: number,
  cursor: number,
  currentLength: number
): boolean {
  return cutActive && cursor >= currentLength && sourceIsCut(cutRanges, index)
}

function cutActiveAfterWrite(cutActive: boolean, overwrote: boolean): boolean {
  return overwrote ? false : cutActive
}

function cutActiveAfterClear(cutActive: boolean, cleared: boolean): boolean {
  return cleared ? false : cutActive
}

function createCutSlots(cutRanges: readonly RetainedCutRange[]): boolean[] | null {
  return cutRanges.length > 0 ? [] : null
}

function padCutSlots(cutSlots: boolean[] | null, from: number, to: number): void {
  if (cutSlots) {
    cutSlots.length = to
    cutSlots.fill(false, from, to)
  }
}

function pushCutSlot(cutSlots: boolean[] | null, fromCut: boolean): void {
  cutSlots?.push(fromCut)
}

function setCutSlot(cutSlots: boolean[] | null, index: number, fromCut: boolean): void {
  if (cutSlots) {
    cutSlots[index] = fromCut
  }
}

function truncateCutSlots(cutSlots: boolean[] | null, length: number): void {
  if (cutSlots) {
    cutSlots.length = Math.min(cutSlots.length, length)
  }
}

function blankCutSlots(cutSlots: boolean[] | null, end: number): void {
  if (cutSlots) {
    cutSlots.fill(false, 0, Math.min(end, cutSlots.length))
  }
}

function cutRangesFromSlots(cutSlots: boolean[] | null): readonly RetainedCutRange[] {
  if (cutSlots === null) {
    return EMPTY_CUT_RANGES
  }
  const ranges: RetainedCutRange[] = []
  let start = -1
  for (let index = 0; index <= cutSlots.length; index += 1) {
    const cut = cutSlots[index] === true
    if (cut && start === -1) {
      start = index
    } else if (!cut && start !== -1) {
      ranges.push({ start, end: index })
      start = -1
    }
  }
  return ranges.length > 0 ? ranges : EMPTY_CUT_RANGES
}

export function applyTerminalLineControls(
  line: string,
  cutContentRanges?: readonly RetainedCutRange[]
): {
  text: string
  cursorColumn: number
  hadControl: boolean
  cutContentSurvived: boolean
  cutContentRanges: readonly RetainedCutRange[]
} {
  const carriageIndex = line.lastIndexOf('\r')
  const latestRedraw = carriageIndex !== -1 ? line.slice(carriageIndex + 1) : line
  const cutRanges = redrawCutRanges(carriageIndex, latestRedraw, cutContentRanges)
  const firstEsc = latestRedraw.indexOf('\u001b')
  const firstBs = latestRedraw.indexOf('\u0008')
  if (firstEsc === -1 && firstBs === -1) {
    return {
      text: latestRedraw,
      cursorColumn: latestRedraw.length,
      hadControl: carriageIndex !== -1,
      cutContentSurvived: cutRanges.length > 0,
      cutContentRanges: cutRanges
    }
  }
  // Fast path for spinner/status redraws (\r\x1b[2K..., optional trailing \x1b[K): avoid per-char array allocation.
  if (firstBs === -1) {
    if (firstEsc === 0) {
      const skip = leadingEraseLineSkip(latestRedraw)
      if (skip > 0) {
        const nextEsc = latestRedraw.indexOf('\u001b', skip)
        if (nextEsc === -1) {
          const text = latestRedraw.slice(skip)
          return {
            text,
            cursorColumn: text.length,
            hadControl: true,
            cutContentSurvived: false,
            cutContentRanges: EMPTY_CUT_RANGES
          }
        }
        if (isTrailingEraseToLineEnd(latestRedraw, nextEsc)) {
          const text = latestRedraw.slice(skip, nextEsc)
          return {
            text,
            cursorColumn: text.length,
            hadControl: true,
            cutContentSurvived: false,
            cutContentRanges: EMPTY_CUT_RANGES
          }
        }
      }
    } else if (isTrailingEraseToLineEnd(latestRedraw, firstEsc)) {
      const text = latestRedraw.slice(0, firstEsc)
      const remainingCutRanges = clipCutRanges(cutRanges, firstEsc)
      return {
        text,
        cursorColumn: text.length,
        hadControl: true,
        cutContentSurvived: remainingCutRanges.length > 0,
        cutContentRanges: remainingCutRanges
      }
    }
  }

  const chars: string[] = []
  const cutSlots = createCutSlots(cutRanges)
  let cutActive = cutRanges.length > 0
  let cursor = 0
  const moveCursorTo = (nextCursor: number): void => {
    cursor = clampTerminalPreviewCursor(nextCursor)
  }
  const writeChar = (char: string, fromCut: boolean): void => {
    if (cursor > chars.length) {
      const oldLength = chars.length
      chars.length = cursor
      chars.fill(' ', oldLength, cursor)
      padCutSlots(cutSlots, oldLength, cursor)
    }
    if (cursor >= chars.length) {
      chars.push(char)
      pushCutSlot(cutSlots, fromCut)
    } else {
      const replaced = codeAt(chars, cursor)
      chars[cursor] = char
      blankStrandedHalf(chars, cursor, replaced, char.charCodeAt(0), (blanked) => {
        setCutSlot(cutSlots, blanked, false)
      })
      setCutSlot(cutSlots, cursor, fromCut)
    }
    cursor += 1
  }
  for (let index = 0; index < latestRedraw.length; index += 1) {
    const char = latestRedraw[index]
    if (char === '\u0008') {
      if (cursor > 0) {
        cursor -= 1
      }
    } else if (char === '\u001b') {
      const parsed = parseAnsiControlSequence(latestRedraw, index)
      if (!parsed) {
        continue
      }
      index = parsed.endIndex
      if (parsed.kind !== 'csi') {
        continue
      }
      if (!hasCanonicalNumericCsiParams(parsed.params)) {
        continue
      }
      if (parsed.final === 'K') {
        const mode = parsed.firstParam ?? 0
        if (mode === 0 && cursor < chars.length) {
          const eraseEnd = cursor > 0 && isLowSurrogate(codeAt(chars, cursor)) ? cursor - 1 : cursor
          chars.length = eraseEnd
          truncateCutSlots(cutSlots, eraseEnd)
          cutActive = cutActiveAfterClear(cutActive, eraseEnd === 0)
        } else if (mode === 1) {
          const deleteCount = Math.min(cursor + 1, chars.length)
          const eraseEnd = isLowSurrogate(codeAt(chars, deleteCount))
            ? deleteCount + 1
            : deleteCount
          const clearedAll = eraseEnd === chars.length
          chars.fill(' ', 0, eraseEnd)
          blankCutSlots(cutSlots, eraseEnd)
          cutActive = cutActiveAfterClear(cutActive, clearedAll)
        } else if (mode === 2) {
          chars.length = 0
          truncateCutSlots(cutSlots, 0)
          cutActive = false
        }
      } else if (parsed.final === 'G' || parsed.final === '`') {
        moveCursorTo((parsed.firstParam ?? 1) - 1)
      } else if (parsed.final === 'D') {
        cursor = Math.max(0, cursor - (parsed.firstParam ?? 1))
      } else if (parsed.final === 'C') {
        moveCursorTo(cursor + (parsed.firstParam ?? 1))
      }
    } else {
      const overwrote = cursor < chars.length
      writeChar(char, sourceCutSurvived(cutActive, cutRanges, index, cursor, chars.length))
      cutActive = cutActiveAfterWrite(cutActive, overwrote)
    }
  }
  const finalCutRanges = cutRangesFromSlots(cutSlots)
  return {
    text: chars.join(''),
    cursorColumn: cursor,
    hadControl: true,
    cutContentSurvived: finalCutRanges.length > 0,
    cutContentRanges: finalCutRanges
  }
}

function codeAt(chars: string[], index: number): number {
  return chars[index]?.charCodeAt(0) ?? 0
}

// Why: cells are UTF-16 units, so writing or erasing one half of a surrogate pair would strand the
// other half; clear both, as a terminal clears the whole wide cell.
function blankStrandedHalf(
  chars: string[],
  index: number,
  replaced: number,
  written: number,
  onBlank?: (index: number) => void
): void {
  if (isHighSurrogate(replaced)) {
    if (!isHighSurrogate(written) && isLowSurrogate(codeAt(chars, index + 1))) {
      chars[index + 1] = ' '
      onBlank?.(index + 1)
    }
  } else if (
    isLowSurrogate(replaced) &&
    !isLowSurrogate(written) &&
    isHighSurrogate(codeAt(chars, index - 1))
  ) {
    chars[index - 1] = ' '
    onBlank?.(index - 1)
  }
}

export function clampTerminalPreviewCursor(nextCursor: number): number {
  if (!Number.isFinite(nextCursor)) {
    return MAX_TAIL_PARTIAL_CHARS
  }
  return Math.min(MAX_TAIL_PARTIAL_CHARS, Math.max(0, Math.floor(nextCursor)))
}
