import { readHeldPtyTail } from '../../query/pty-terminal-read'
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
}

/** Runs as its process ends. A repeated exit report finds the output released and keeps the first. */
export function keepEndedTerminalOutput(pty: RuntimePtyWorktreeRecord, endedOnItsOwn: boolean) {
  if (!endedOnItsOwn) {
    pty.endedOutput = null
  } else if (pty.connected || pty.tailBuffer.length > 0 || pty.tailPartialLine !== '') {
    const last = readHeldPtyTail('', pty, {})
    pty.endedOutput = {
      preview: detached(last.tail),
      completed: detached(lastWholeLines(pty.tailTranscriptBuffer)),
      linesTotal: pty.tailLinesTotal,
      truncated: last.truncated || last.limited === true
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

function lastWholeLines(lines: TerminalTailLineSource): string[] {
  const kept = lines.slice(-DEFAULT_TERMINAL_READ_LIMIT)
  let chars = 0
  let start = kept.length
  while (start > 0 && chars + kept[start - 1]!.length <= MAX_TERMINAL_PREVIEW_CHARS) {
    start -= 1
    chars += kept[start]!.length
  }
  return kept.slice(start)
}

/** Copies the lines: a short slice would keep its whole output chunk in memory. */
function detached(lines: string[]): string[] {
  return lines.length > 0 ? lines.join('\n').split('\n') : []
}
