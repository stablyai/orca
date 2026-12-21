const MARK = /^__orca_run_[0-9a-f]{32}$/
// Long enough to hold the end of a mark split across chunks: `<mark>_done_255\r\n`.
const CARRY_LENGTH = '__orca_run_'.length + 32 + '_done_255\r\n'.length - 1

type CodeBlockRun = { boundPty?: string; startedOn?: string; exitCode?: number }

/** Code-block runs this host launched, read from the PTY stream as it arrives: their start and done
 *  marks, which a tail read can lose past its buffer. Idle (no run going) it costs one check. */
export class CodeBlockRuns {
  private readonly runs = new Map<string, CodeBlockRun>()
  private readonly carryByPty = new Map<string, string>()

  expect(mark: string): void {
    this.runs.set(mark, {})
  }

  bind(mark: string, ptyId: string): void {
    const run = this.runs.get(mark)
    if (run) {
      run.boundPty = ptyId
    }
  }

  forget(mark: string): void {
    this.runs.delete(mark)
    if (!this.anyGoing()) {
      this.carryByPty.clear()
    }
  }

  forgetPty(ptyId: string): void {
    for (const [mark, run] of this.runs) {
      if (run.boundPty === ptyId || run.startedOn === ptyId) {
        this.runs.delete(mark)
      }
    }
    this.carryByPty.delete(ptyId)
  }

  scan(ptyId: string, data: string): void {
    if (!this.anyGoing()) {
      return
    }
    // The previous chunk's end, so a mark split across chunks still matches.
    const text = (this.carryByPty.get(ptyId) ?? '') + data
    for (const [mark, run] of this.runs) {
      if (run.exitCode !== undefined || (run.boundPty ?? ptyId) !== ptyId) {
        continue
      }
      let from = 0
      if (run.startedOn === undefined) {
        from = text.indexOf(`${mark}_start`)
        if (from === -1) {
          continue
        }
        run.startedOn = ptyId
      } else if (run.startedOn !== ptyId) {
        continue
      }
      const done = new RegExp(`${mark}_done_(\\d{1,3})\\r?\\n`).exec(text.slice(from))
      if (done) {
        run.exitCode = Number(done[1])
      }
    }
    if (this.anyGoing()) {
      this.carryByPty.set(ptyId, text.slice(-CARRY_LENGTH))
    } else {
      this.carryByPty.clear()
    }
  }

  /** Only the PTY that printed the marks answers for them; any other mark or terminal is not started. */
  stateOn(mark: string, ptyId: string): { started: boolean; exitCode?: number } {
    const run = MARK.test(mark) ? this.runs.get(mark) : undefined
    if (run?.startedOn !== ptyId) {
      return { started: false }
    }
    return run.exitCode === undefined
      ? { started: true }
      : { started: true, exitCode: run.exitCode }
  }

  /** For a code-block run's PTY, the check right before each write: a finished run holds its terminal
   *  only to swallow late keys, so a reply sent there would be lost. */
  writeGuard(ptyId: string | undefined): ((ptyId?: string) => void) | undefined {
    const isRun = [...this.runs.values()].some(
      (run) => ptyId !== undefined && (run.boundPty === ptyId || run.startedOn === ptyId)
    )
    if (!isRun) {
      return undefined
    }
    return (writePtyId) => {
      const finished = [...this.runs.values()].some(
        (run) => run.startedOn === writePtyId && run.exitCode !== undefined
      )
      if (finished) {
        throw new Error('terminal_guard_not_writable')
      }
    }
  }

  private anyGoing(): boolean {
    for (const run of this.runs.values()) {
      if (run.exitCode === undefined) {
        return true
      }
    }
    return false
  }
}
