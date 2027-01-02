import { MANUAL_AGENT_COMMAND_MAX_CHARS } from './agent-command-inference-limit'

/** The shell line as typed so far, to spot an agent started by hand. */
export class TypedShellCommand {
  /** The line outgrew what is followed; nothing counts until the command ends. */
  suspended = false
  private line = ''
  private cursor = 0

  clear(): void {
    this.line = ''
    this.cursor = 0
  }

  take(): string {
    const line = this.line.trim()
    this.clear()
    return line
  }

  cancelSuspension(): void {
    if (this.suspended) {
      this.suspended = false
      this.clear()
    }
  }

  insert(char: string): void {
    if (this.line.length >= MANUAL_AGENT_COMMAND_MAX_CHARS) {
      this.suspended = true
      return
    }
    this.line = this.line.slice(0, this.cursor) + char + this.line.slice(this.cursor)
    this.cursor += 1
  }

  deleteWord(): void {
    const before = this.line.slice(0, this.cursor).replace(/[^\S\r\n]*\S+[^\S\r\n]*$/, '')
    this.line = before + this.line.slice(this.cursor)
    this.cursor = before.length
  }

  deleteCharacter(): void {
    if (this.cursor === 0) {
      return
    }
    this.line = this.line.slice(0, this.cursor - 1) + this.line.slice(this.cursor)
    this.cursor -= 1
  }

  /** The index after a CSI sequence at `index`, or null when none is complete there. */
  consumeCsi(data: string, index: number): number | null {
    if (data.charCodeAt(index) !== 0x1b || data[index + 1] !== '[') {
      return null
    }
    let end = index + 2
    while (end < data.length && /[0-9;?]/.test(data[end]!)) {
      end += 1
    }
    const final = data[end]
    if (!final || !/[~A-Za-z]/.test(final)) {
      return null
    }
    this.applyCsi(final, data.slice(index + 2, end))
    return end + 1
  }

  // Only bare one-column cursor moves preserve the shadow line; modified/parameterized moves require reset to avoid desynchronization.
  private applyCsi(final: string, params: string): void {
    if (final === 'D' && params === '') {
      this.moveCursor(-1)
    } else if (final === 'C' && params === '') {
      this.moveCursor(1)
    } else if (final === 'H' || (final === '~' && params === '1')) {
      this.cursor = 0
    } else if (final === 'F' || (final === '~' && params === '4')) {
      this.cursor = this.line.length
    } else if (final === '~' && params === '3') {
      this.deleteCharacterAtCursor()
    } else if (final === '~' && (params === '200' || params === '201')) {
      // Bracketed paste wrappers are terminal framing, not shell command text.
    } else {
      this.clear()
    }
  }

  private deleteCharacterAtCursor(): void {
    if (this.cursor < this.line.length) {
      this.line = this.line.slice(0, this.cursor) + this.line.slice(this.cursor + 1)
    }
  }

  private moveCursor(delta: number): void {
    this.cursor = Math.min(this.line.length, Math.max(0, this.cursor + delta))
  }
}
