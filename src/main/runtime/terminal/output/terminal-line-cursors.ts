import { sleptCursorCount } from '../recovery/slept-agent-terminal-read'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'

function raiseTailLinesTotal(
  record: { tailLinesTotal: number; tailCutLineNumbers: readonly number[] },
  nextTotal: number
): void {
  const delta = nextTotal - record.tailLinesTotal
  if (delta <= 0) {
    return
  }
  record.tailLinesTotal = nextTotal
  if (record.tailCutLineNumbers.length > 0) {
    record.tailCutLineNumbers = record.tailCutLineNumbers.map((lineNumber) => lineNumber + delta)
  }
}

/** Carries a line count over when a new process takes a terminal over, so older cursors still read. */
export class TerminalLineCursors {
  constructor(private readonly identity: TerminalIdentitySource) {}

  /** A process taking over a handle a stopped process held (a slept agent's resume) continues its
   *  line cursors, so a cursor issued before the takeover still reads everything the new one prints. */
  continueHandle(handle: string, ptyId: string): void {
    const record = this.identity.handles.get(handle)
    const next = this.identity.ptys.get(ptyId)
    const stopped = record?.ptyId ? this.identity.ptys.get(record.ptyId) : undefined
    if (
      !record?.ptyId ||
      record.ptyId === ptyId ||
      !next ||
      next.linesContinuedFrom === record.ptyId ||
      stopped?.connected
    ) {
      return
    }
    const leaf = this.identity.leaves.get(runtimeLeafKey(record.tabId, record.leafId))
    raiseTailLinesTotal(next, next.tailLinesTotal + sleptCursorCount(stopped, leaf))
    next.linesContinuedFrom = record.ptyId
  }

  /** A pane's first terminal continues the line count its saved output was read under, so a cursor
   *  issued before the start still reads everything the terminal prints. Returns that count. */
  continueSavedPane(ptyId: string, tabId: string, leafId: string): number {
    const leaf = this.identity.leaves.get(runtimeLeafKey(tabId, leafId))
    const pty = this.identity.ptys.get(ptyId)
    const linesTotal = Math.max(
      pty?.tailLinesTotal ?? 0,
      leaf?.ptyId === null ? leaf.tailLinesTotal : 0
    )
    if (pty) {
      raiseTailLinesTotal(pty, linesTotal)
    }
    return linesTotal
  }
}
