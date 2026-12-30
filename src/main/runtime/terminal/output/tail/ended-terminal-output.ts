import { readHeldPtyTail } from '../../query/pty-terminal-read'
import {
  ptyFiledIn,
  type RuntimePtyWorktreeRecord
} from '../../records/runtime-terminal-state-records'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { TerminalLineRing } from './terminal-line-ring'
import { DEFAULT_TERMINAL_READ_LIMIT, MAX_TERMINAL_PREVIEW_CHARS } from './terminal-tail-limits'
import type { TerminalTailLineSource } from './terminal-tail-state'

/** The end of an ended terminal's output, at most what one default read returns. */
export type EndedTerminalOutput = {
  preview: string[]
  completed: string[]
  linesTotal: number
  truncated: boolean
  oldestCompletedLineSliced?: boolean
  clippedCompletedOffsets?: number[]
}

/** Runs as its process ends. A repeated exit report finds the output released and keeps the first. */
export function keepEndedTerminalOutput(pty: RuntimePtyWorktreeRecord, endedOnItsOwn: boolean) {
  if (!endedOnItsOwn) {
    pty.endedOutput = null
  } else if (pty.connected || pty.tailBuffer.length > 0 || pty.tailPartialLine.length > 0) {
    const last = readHeldPtyTail('', pty, {})
    const whole = lastWholeLines(pty.tailTranscriptBuffer)
    pty.endedOutput = {
      preview: detached(last.tail),
      completed: detached(whole.lines),
      linesTotal: pty.tailLinesTotal,
      truncated: last.truncated || last.limited === true,
      oldestCompletedLineSliced: whole.slicedFirstLine,
      ...(whole.clippedOffsets.length > 0 ? { clippedCompletedOffsets: whole.clippedOffsets } : {})
    }
  }
}

export function forgetEndedTerminalOutputs(
  ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  removedWorktreeId: string
): void {
  for (const pty of ptys.values()) {
    if (!pty.connected && ptyFiledIn(pty.worktreeId, removedWorktreeId, 'every')) {
      pty.endedOutput = null
    }
  }
}

function lastWholeLines(lines: TerminalTailLineSource): {
  lines: string[]
  slicedFirstLine: boolean
  clippedOffsets: number[]
} {
  const windowStart = Math.max(0, lines.length - DEFAULT_TERMINAL_READ_LIMIT)
  const kept = lines.slice(windowStart)
  let chars = 0
  let start = kept.length
  while (start > 0 && chars + kept[start - 1]!.length <= MAX_TERMINAL_PREVIEW_CHARS) {
    start -= 1
    chars += kept[start]!.length
  }
  const last = kept.at(-1)
  if (start === kept.length && last !== undefined) {
    const absLast = windowStart + kept.length - 1
    return {
      lines: [sliceTailAtCodeUnitLimit(last, MAX_TERMINAL_PREVIEW_CHARS)],
      slicedFirstLine: last.length > MAX_TERMINAL_PREVIEW_CHARS,
      clippedOffsets:
        lines instanceof TerminalLineRing ? lines.getClippedOffsets(absLast, absLast + 1) : []
    }
  }
  return {
    lines: kept.slice(start),
    slicedFirstLine: false,
    clippedOffsets:
      lines instanceof TerminalLineRing
        ? lines.getClippedOffsets(windowStart + start, lines.length)
        : []
  }
}

/** Copies the lines: a short slice would keep its whole output chunk in memory. */
function detached(lines: string[]): string[] {
  return lines.length > 0 ? lines.join('\n').split('\n') : []
}
