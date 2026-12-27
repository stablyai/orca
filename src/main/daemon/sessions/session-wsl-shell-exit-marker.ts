import {
  WSL_SHELL_EXIT_MARKER_PREFIX as PREFIX,
  WSL_SHELL_EXIT_MARKER_TERMINATOR as TERMINATOR
} from '../../../shared/shell/wsl/wsl-shell-exit-marker'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

// Holds a marker split across chunks: the prefix, up to three status digits and the terminator.
const TAIL_CHARS = PREFIX.length + 4
// The shell exits right after its marker; this much later output means it was not its exit.
const MAX_CHARS_AFTER_MARKER = 1024

/** The exit status a WSL bridge pane's guest shell last reported in its exit marker, if recent. */
export class WslShellExitMarkerScanner {
  // The end of the previous chunk, so a marker split across chunks is still found.
  private tail = ''
  private status: number | undefined
  private charsSince = 0

  observe(data: string): void {
    // lastIndexOf is the one pass over the chunk; a marker split into it starts with ESC in the tail.
    let found = findMarker(data)
    if (!found && this.tail) {
      const head = findMarker(this.tail + data.slice(0, TAIL_CHARS))
      found = head && { status: head.status, end: head.end - this.tail.length }
    }
    if (found) {
      this.status = found.status
      this.charsSince = data.length - found.end
    } else {
      this.charsSince += data.length
    }
    if (this.charsSince > MAX_CHARS_AFTER_MARKER) {
      this.status = undefined
    }
    const tail =
      data.length >= TAIL_CHARS ? data.slice(-TAIL_CHARS) : (this.tail + data).slice(-TAIL_CHARS)
    const escape = tail.lastIndexOf('\x1b')
    // Only an unfinished marker can cross chunks. A slice alone pins the entire PTY write.
    const candidate = escape === -1 ? '' : tail.slice(escape)
    this.tail =
      candidate &&
      (PREFIX.startsWith(candidate) ||
        (candidate.startsWith(PREFIX) && !candidate.includes(TERMINATOR)))
        ? ownRetainedString(candidate)
        : ''
  }

  get reportedStatus(): number | undefined {
    return this.status
  }
}

/** The last complete marker in `text` with a 0-255 status, and the index just past it. */
function findMarker(text: string): { status: number; end: number } | undefined {
  // A later malformed or unfinished candidate must not hide a valid one, or chunking would decide.
  for (let at = text.lastIndexOf(PREFIX); at !== -1; at = text.lastIndexOf(PREFIX, at - 1)) {
    // The terminator follows at most 3 digits; looking further would make bare prefixes quadratic.
    const start = at + PREFIX.length
    const terminator = text.slice(start, start + 4).indexOf(TERMINATOR)
    const digits = terminator === -1 ? '' : text.slice(start, start + terminator)
    if (/^\d{1,3}$/.test(digits) && Number(digits) <= 255) {
      return { status: Number(digits), end: start + terminator + 1 }
    }
    if (at === 0) {
      break
    }
  }
  return undefined
}

/**
 * Marks an exit the guest shell reported itself: its marker's status equals the code wsl.exe
 * relayed, and is below 128 (a shell a signal ended reports 128+n, or nothing at all).
 */
export function withWslShellReportedExit(
  cause: TerminalExitCause,
  code: number,
  reportedStatus: number | undefined
): TerminalExitCause {
  return cause.kind === 'exited' &&
    reportedStatus !== undefined &&
    reportedStatus === code &&
    code < 128
    ? { ...cause, wslShellReportedExit: true }
    : cause
}
