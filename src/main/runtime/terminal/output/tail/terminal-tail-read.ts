import type {
  RuntimeTerminalProjection,
  RuntimeTerminalRead,
  RuntimeTerminalState
} from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { isTooTallForAgentTuiClear } from '#shared/agent-launch/startup/agent-tui-input-clear'
import { sliceFromCodeUnitStart } from '../../../../../shared/text/surrogate-safe-text-slice'
import { trimTerminalLineRight } from './terminal-tail-line-controls'
import { sliceTailLines, tailLineAt, type TerminalTailLineSource } from './terminal-tail-state'
import {
  DEFAULT_TERMINAL_READ_LIMIT,
  MAX_PREVIEW_CHARS,
  MAX_TERMINAL_PREVIEW_CHARS,
  MAX_TERMINAL_READ_LIMIT
} from './terminal-tail-limits'

export function terminalReadLimit(limit: number | undefined, defaultLimit: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
    return defaultLimit
  }
  return Math.min(Math.max(1, Math.floor(limit)), MAX_TERMINAL_READ_LIMIT)
}

function trimTerminalPreviewToCharacterBudget(
  lines: string[],
  characterBudget: number
): { tail: string[]; limited: boolean; omittedLineCount: number; slicedFirstLine: boolean } {
  let totalCharacters = lines.reduce((sum, line) => sum + line.length, 0)
  if (totalCharacters <= characterBudget) {
    return { tail: lines, limited: false, omittedLineCount: 0, slicedFirstLine: false }
  }

  let omittedLineCount = 0
  while (
    omittedLineCount < lines.length &&
    totalCharacters - lines[omittedLineCount].length >= characterBudget
  ) {
    totalCharacters -= lines[omittedLineCount].length
    omittedLineCount += 1
  }
  const tail = omittedLineCount > 0 ? lines.slice(omittedLineCount) : [...lines]

  let slicedFirstLine = false
  if (tail.length > 0 && totalCharacters > characterBudget) {
    tail[0] = sliceFromCodeUnitStart(tail[0], totalCharacters - characterBudget)
    slicedFirstLine = true
  }

  return { tail, limited: true, omittedLineCount, slicedFirstLine }
}

/** A long line is cut before a word: a secret without its beginning would not be recognized and masked. */
function endOfUnfinishedLine(line: string): string {
  if (line.length <= MAX_PREVIEW_CHARS) {
    return line
  }
  const end = line.slice(-MAX_PREVIEW_CHARS)
  const space = end.search(/\s\S/)
  return `…${space === -1 ? '' : end.slice(space + 1)}`
}

export function readTerminalTail(args: {
  handle: string
  status: RuntimeTerminalState
  previewLines: TerminalTailLineSource
  completedLines: TerminalTailLineSource
  partialLine: string
  completedLineCount: number
  bufferTruncated: boolean
  /** Completed line numbers whose start was cut; a cursor page containing one is truncated. */
  cutLineNumbers?: readonly number[]
  cursor?: number
  limit?: number
}): RuntimeTerminalRead {
  const oldestCursor = Math.max(0, args.completedLineCount - args.completedLines.length)
  const latestCursor = args.completedLineCount
  const partialLine = trimTerminalLineRight(args.partialLine)

  if (typeof args.cursor === 'number' && args.cursor >= 0) {
    const limit = terminalReadLimit(args.limit, MAX_TERMINAL_READ_LIMIT)
    const unfinishedLine = endOfUnfinishedLine(partialLine)
    const unfinished = unfinishedLine ? { unfinishedLine } : {}
    if (args.cursor > latestCursor) {
      return {
        handle: args.handle,
        status: args.status,
        tail: [],
        truncated: false,
        limited: false,
        oldestCursor: String(oldestCursor),
        nextCursor: String(latestCursor),
        latestCursor: String(latestCursor),
        returnedLineCount: 0,
        ...unfinished
      }
    }
    // Why: `tail` holds completed lines only, so a partial isn't delivered once as "hel" then again as "hello" after the newline.
    const startCursor = Math.max(args.cursor, oldestCursor)
    const startIndex = startCursor - oldestCursor
    const availableCount = Math.max(0, args.completedLines.length - startIndex)
    const tail = sliceTailLines(args.completedLines, startIndex, startIndex + limit)
    const nextCursor = startCursor + tail.length
    const cutInPage =
      args.cutLineNumbers?.some(
        (lineNumber) => lineNumber >= startCursor && lineNumber < nextCursor
      ) ?? false
    return {
      handle: args.handle,
      status: args.status,
      tail,
      truncated: args.cursor < oldestCursor || cutInPage,
      limited: tail.length < availableCount,
      oldestCursor: String(oldestCursor),
      nextCursor: String(nextCursor),
      latestCursor: String(latestCursor),
      returnedLineCount: tail.length,
      ...(nextCursor === latestCursor ? unfinished : {})
    }
  }

  // Why: un-cursored reads are preview reads — return the latest bounded view; the larger buffer stays available via cursor reads + --limit.
  const limit = terminalReadLimit(args.limit, DEFAULT_TERMINAL_READ_LIMIT)
  const hasPartial = partialLine.length > 0
  const allLineCount = args.previewLines.length + (hasPartial ? 1 : 0)
  let lineBoundedTail: string[]
  if (hasPartial) {
    if (limit <= 1) {
      lineBoundedTail = [partialLine]
    } else {
      lineBoundedTail = sliceTailLines(args.previewLines, -(limit - 1))
      lineBoundedTail.push(partialLine)
    }
  } else {
    lineBoundedTail = sliceTailLines(args.previewLines, -limit)
  }
  const charBoundedTail = trimTerminalPreviewToCharacterBudget(
    lineBoundedTail,
    MAX_TERMINAL_PREVIEW_CHARS
  )
  const lineBoundedStartIndex = Math.max(0, allLineCount - lineBoundedTail.length)
  const charBoundedStartIndex = lineBoundedStartIndex + charBoundedTail.omittedLineCount
  const hasPageableOmittedCompletedLines =
    Math.min(args.completedLineCount, charBoundedStartIndex) > 0 ||
    (charBoundedTail.slicedFirstLine && charBoundedStartIndex < args.completedLineCount)
  // Why: a long partial line trimmed by the char budget can't be recovered via nextCursor, since cursor reads only page completed lines.
  const truncatedByNonPageablePartial = charBoundedTail.limited && !hasPageableOmittedCompletedLines
  return {
    handle: args.handle,
    status: args.status,
    tail: charBoundedTail.tail,
    truncated: args.bufferTruncated || truncatedByNonPageablePartial,
    limited: lineBoundedTail.length < allLineCount || charBoundedTail.limited,
    oldestCursor: String(oldestCursor),
    nextCursor: String(latestCursor),
    latestCursor: String(latestCursor),
    returnedLineCount: charBoundedTail.tail.length
  }
}

export function shouldFallbackToVisibleTerminalSnapshot(
  read: RuntimeTerminalRead,
  opts: { cursor?: number; limit?: number }
): boolean {
  if (typeof opts.cursor === 'number') {
    return false
  }
  if (read.tail.length === 0) {
    return false
  }
  const hasSubstantialBlankTail =
    read.limited === true || read.truncated || read.tail.length >= DEFAULT_TERMINAL_READ_LIMIT
  return hasSubstantialBlankTail && read.tail.every((line) => line.trim().length === 0)
}

export function visibleNonBlankTerminalLines(lines: string[]): string[] {
  return lines.map((line) => line.trimEnd()).filter((line) => line.trim().length > 0)
}

export function buildVisibleSnapshotReadFallback(
  read: RuntimeTerminalRead,
  projection: RuntimeTerminalProjection,
  limit: number | undefined
): RuntimeTerminalRead {
  const { lines: visibleLines, tailRows, composerScrolledPart } = projection
  // Why: a phone refuses to clear a draft this tall, but only `draft` tells it one is there.
  const draft =
    projection.draft ??
    (isTooTallForAgentTuiClear(composerScrolledPart) ? composerScrolledPart : undefined)
  const lineLimit = terminalReadLimit(limit, DEFAULT_TERMINAL_READ_LIMIT)
  const lineBoundedTail = visibleLines.slice(-lineLimit)
  const charBoundedTail = trimTerminalPreviewToCharacterBudget(
    lineBoundedTail,
    MAX_TERMINAL_PREVIEW_CHARS
  )
  const boundedRows =
    tailRows?.length === visibleLines.length
      ? tailRows
          .slice(-lineLimit)
          .slice(charBoundedTail.omittedLineCount)
          .map((row, index) => ({ ...row, wrapped: index > 0 && row.wrapped }))
      : undefined
  const { tailRows: _priorRows, ...streamRead } = read
  return {
    ...streamRead,
    tail: charBoundedTail.tail,
    ...(boundedRows ? { tailRows: boundedRows } : {}),
    limited:
      read.limited || lineBoundedTail.length < visibleLines.length || charBoundedTail.limited,
    returnedLineCount: charBoundedTail.tail.length,
    source: 'screen',
    ...(draft ? { draft } : {})
  }
}

export function labelTerminalReadSource(read: RuntimeTerminalRead): RuntimeTerminalRead {
  return read.source ? read : { ...read, source: 'stream' }
}

/** A terminal's last nonblank lines from the tail its record keeps, readable after its process is gone. */
export function terminalLastOutput(
  record: { tailBuffer: TerminalTailLineSource; tailPartialLine: string } | undefined,
  lineCount = 15
): string | undefined {
  if (!record || lineCount <= 0) {
    return undefined
  }
  const collected: string[] = []
  if (record.tailPartialLine.length > 0) {
    const trimmed = record.tailPartialLine.trimEnd()
    if (trimmed.trim().length > 0) {
      collected.push(trimmed)
    }
  }
  for (
    let index = record.tailBuffer.length - 1;
    index >= 0 && collected.length < lineCount;
    index -= 1
  ) {
    const trimmed = tailLineAt(record.tailBuffer, index).trimEnd()
    if (trimmed.trim().length > 0) {
      collected.push(trimmed)
    }
  }
  if (collected.length === 0) {
    return undefined
  }
  collected.reverse()
  return collected.join('\n')
}
