/** Renderer-local ordering only. This does not prove a PTY write or TUI application. */
export type RendererHumanInputCapture = Readonly<{
  sequence: number
  source: 'xterm-data' | 'ime-commit'
  data: string
}>

export class RendererHumanInputSequence {
  private nextSequence = 1
  private pendingImeCommit: RendererHumanInputCapture | null = null

  beginImeCommit(data: string): RendererHumanInputCapture {
    const capture = this.capture(data, 'ime-commit')
    // A missing or reordered onData leaves this capture unpaired. It is never reused as proof.
    this.pendingImeCommit = capture
    return capture
  }

  endImeCommit(): void {
    this.pendingImeCommit = null
  }

  captureOnData(data: string, wasUserInput: boolean): RendererHumanInputCapture | null {
    const pending = this.pendingImeCommit
    if (pending && pending.data === data) {
      this.pendingImeCommit = null
      return pending
    }
    if (!wasUserInput) {
      return null
    }
    // A different human event supersedes an unpaired IME commit; never attach its number
    // to a later identical keystroke.
    this.pendingImeCommit = null
    return this.capture(data, 'xterm-data')
  }

  private capture(
    data: string,
    source: RendererHumanInputCapture['source']
  ): RendererHumanInputCapture {
    if (!Number.isSafeInteger(this.nextSequence)) {
      throw new Error('Renderer human input capture sequence exhausted')
    }
    return { sequence: this.nextSequence++, source, data }
  }
}
