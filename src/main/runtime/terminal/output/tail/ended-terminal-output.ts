import { readHeldPtyTail } from '../../query/pty-terminal-read'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  ptyFiledIn,
  type RuntimePtyWorktreeRecord
} from '../../records/runtime-terminal-state-records'
import { DEFAULT_TERMINAL_READ_LIMIT, MAX_TERMINAL_PREVIEW_CHARS } from './terminal-tail-limits'
import type { TerminalTailLineSource } from './terminal-tail-state'

/** The end of an ended terminal's output, at most what one default read returns. */
export type EndedTerminalOutput = {
  preview: string[]
  completed: string[]
  linesTotal: number
  truncated: boolean
  cutLineNumbers: readonly number[]
}

/** Runs as its process ends. A repeated exit report finds the output released and keeps the first. */
export function keepEndedTerminalOutput(pty: RuntimePtyWorktreeRecord, endedOnItsOwn: boolean) {
  if (!endedOnItsOwn) {
    pty.endedOutput = null
  } else if (pty.connected || pty.tailBuffer.length > 0 || pty.tailPartialLine !== '') {
    const last = readHeldPtyTail('', pty, {})
    const whole = lastWholeLines(pty.tailTranscriptBuffer)
    const oldestCursor = pty.tailLinesTotal - whole.lines.length
    const cutLineNumbers = new Set(
      pty.tailCutLineNumbers.filter(
        (lineNumber) => lineNumber >= oldestCursor && lineNumber < pty.tailLinesTotal
      )
    )
    if (whole.sliced && pty.tailLinesTotal > 0) {
      cutLineNumbers.add(pty.tailLinesTotal - 1)
    }
    pty.endedOutput = {
      preview: detached(last.tail),
      completed: detached(whole.lines),
      linesTotal: pty.tailLinesTotal,
      truncated: last.truncated || last.limited === true || whole.sliced,
      cutLineNumbers: [...cutLineNumbers].sort((left, right) => left - right)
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
  sliced: boolean
} {
  const kept = lines.slice(-DEFAULT_TERMINAL_READ_LIMIT)
  let chars = 0
  let start = kept.length
  while (start > 0) {
    const line = kept[start - 1]!
    if (chars + line.length > MAX_TERMINAL_PREVIEW_CHARS) {
      // Why: an oversized newest line keeps its end instead of vanishing from ended cursor reads.
      if (start === kept.length) {
        return {
          lines: [sliceTailAtCodeUnitLimit(line, MAX_TERMINAL_PREVIEW_CHARS)],
          sliced: true
        }
      }
      break
    }
    start -= 1
    chars += line.length
  }
  return { lines: kept.slice(start), sliced: false }
}

/** Copies the lines: a short slice would keep its whole output chunk in memory. */
function detached(lines: string[]): string[] {
  return lines.length > 0 ? lines.join('\n').split('\n') : []
}
