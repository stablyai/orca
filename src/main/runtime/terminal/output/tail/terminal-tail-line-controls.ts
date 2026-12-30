import {
  hasCanonicalNumericCsiParams,
  parseAnsiControlSequence
} from '../terminal-ansi-normalization'
import {
  isHighSurrogate,
  isLowSurrogate,
  sliceTailAtCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'

export function terminalLineContentEnd(line: string): number {
  let end = line.length
  while (end > 0) {
    const code = line.charCodeAt(end - 1)
    if (code !== 0x20 && code !== 0x09) {
      break
    }
    end -= 1
  }
  return end
}

export function trimTerminalLineRight(line: string): string {
  const end = terminalLineContentEnd(line)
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
export function consumeTerminalTailCompleteSegments(
  segments: string[],
  plain: boolean,
  firstLineClipped: boolean
): { lines: string[]; clippedOffsets: number[] } {
  const clippedOffsets: number[] = []
  let totalChars = 0
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!
    const result = plain
      ? null
      : applyTerminalLineControls(segment, index === 0 && firstLineClipped)
    let line = trimTerminalLineRight(result?.text ?? segment)
    let lineClipped = result ? result.clipped : index === 0 && firstLineClipped
    if (line.length > MAX_TAIL_CHARS) {
      line = sliceTailAtCodeUnitLimit(line, MAX_TAIL_PARTIAL_CHARS)
      lineClipped = true
    }
    if (lineClipped) {
      clippedOffsets.push(index)
    }
    segments[index] = line
    totalChars += line.length
    if (totalChars > MAX_TAIL_CHARS) {
      const start = index + 1
      const shiftedClipped: number[] = []
      for (const offset of clippedOffsets) {
        if (offset >= start) {
          shiftedClipped.push(offset - start)
        }
      }
      return { lines: segments.slice(start), clippedOffsets: shiftedClipped }
    }
  }
  return { lines: segments, clippedOffsets }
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

export function applyTerminalLineControls(
  line: string,
  clipped = false
): {
  text: string
  cursorColumn: number
  hadControl: boolean
  clipped: boolean
} {
  const carriageIndex = line.lastIndexOf('\r')
  const latestRedraw = carriageIndex !== -1 ? line.slice(carriageIndex + 1) : line
  clipped = clipped && carriageIndex === -1
  const firstEsc = latestRedraw.indexOf('\u001b')
  const firstBs = latestRedraw.indexOf('\u0008')
  if (firstEsc === -1 && firstBs === -1) {
    return {
      text: latestRedraw,
      cursorColumn: latestRedraw.length,
      hadControl: carriageIndex !== -1,
      clipped
    }
  }
  // Fast path for spinner/status redraws (\r\x1b[2K..., optional trailing \x1b[K): avoid per-char array allocation.
  if (firstBs === -1) {
    if (firstEsc === 0 && !clipped) {
      const skip = leadingEraseLineSkip(latestRedraw)
      if (skip > 0) {
        const nextEsc = latestRedraw.indexOf('\u001b', skip)
        if (nextEsc === -1) {
          const text = latestRedraw.slice(skip)
          return { text, cursorColumn: text.length, hadControl: true, clipped }
        }
        if (isTrailingEraseToLineEnd(latestRedraw, nextEsc)) {
          const text = latestRedraw.slice(skip, nextEsc)
          return { text, cursorColumn: text.length, hadControl: true, clipped }
        }
      }
    } else if (firstEsc > 0 && isTrailingEraseToLineEnd(latestRedraw, firstEsc)) {
      const text = latestRedraw.slice(0, firstEsc)
      return { text, cursorColumn: text.length, hadControl: true, clipped }
    }
  }

  const chars: string[] = []
  let cursor = 0
  const moveCursorTo = (nextCursor: number): void => {
    cursor = clampTerminalPreviewCursor(nextCursor)
  }
  const writeChar = (char: string): void => {
    if (cursor > chars.length) {
      const oldLength = chars.length
      chars.length = cursor
      chars.fill(' ', oldLength, cursor)
    }
    if (cursor >= chars.length) {
      chars.push(char)
    } else {
      const replaced = codeAt(chars, cursor)
      chars[cursor] = char
      blankStrandedHalf(chars, cursor, replaced, char.charCodeAt(0))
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
        if (mode === 2 || (mode === 0 && cursor === 0)) {
          chars.length = 0
          clipped = false
        } else if (mode === 0 && cursor < chars.length) {
          chars.length = cursor > 0 && isLowSurrogate(codeAt(chars, cursor)) ? cursor - 1 : cursor
        } else if (mode === 1) {
          const deleteCount = Math.min(cursor + 1, chars.length)
          chars.fill(
            ' ',
            0,
            isLowSurrogate(codeAt(chars, deleteCount)) ? deleteCount + 1 : deleteCount
          )
        }
      } else if (parsed.final === 'G' || parsed.final === '`') {
        moveCursorTo((parsed.firstParam ?? 1) - 1)
      } else if (parsed.final === 'D') {
        cursor = Math.max(0, cursor - (parsed.firstParam ?? 1))
      } else if (parsed.final === 'C') {
        moveCursorTo(cursor + (parsed.firstParam ?? 1))
      }
    } else {
      writeChar(char)
    }
  }
  return { text: chars.join(''), cursorColumn: cursor, hadControl: true, clipped }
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
  written: number
): void {
  if (isHighSurrogate(replaced)) {
    if (!isHighSurrogate(written) && isLowSurrogate(codeAt(chars, index + 1))) {
      chars[index + 1] = ' '
    }
  } else if (
    isLowSurrogate(replaced) &&
    !isLowSurrogate(written) &&
    isHighSurrogate(codeAt(chars, index - 1))
  ) {
    chars[index - 1] = ' '
  }
}

export function clampTerminalPreviewCursor(nextCursor: number): number {
  if (!Number.isFinite(nextCursor)) {
    return MAX_TAIL_PARTIAL_CHARS
  }
  return Math.min(MAX_TAIL_PARTIAL_CHARS, Math.max(0, Math.floor(nextCursor)))
}
