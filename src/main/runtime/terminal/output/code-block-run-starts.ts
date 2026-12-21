const MARK_START = /^__orca_run_[0-9a-f]{32}$/
const MARK_START_LENGTH = '__orca_run_'.length + 32 + '_start'.length

/** Start marks of code-block runs this host launched, found in the PTY stream as it arrives: a tail
 *  read can lose the mark past the buffer, the stream cannot. Idle (no run pending) it costs one check. */
export class CodeBlockRunStarts {
  private readonly pending = new Set<string>()
  private readonly ptyByMark = new Map<string, string>()
  private readonly startedOnPty = new Map<string, string>()
  private readonly carryByPty = new Map<string, string>()

  expect(mark: string): void {
    this.pending.add(mark)
  }

  bind(mark: string, ptyId: string): void {
    if (this.pending.has(mark) || this.startedOnPty.has(mark)) {
      this.ptyByMark.set(mark, ptyId)
    }
  }

  forget(mark: string): void {
    this.pending.delete(mark)
    this.ptyByMark.delete(mark)
    this.startedOnPty.delete(mark)
    if (this.pending.size === 0) {
      this.carryByPty.clear()
    }
  }

  forgetPty(ptyId: string): void {
    for (const mark of [...this.pending, ...this.startedOnPty.keys()]) {
      if (this.ptyByMark.get(mark) === ptyId || this.startedOnPty.get(mark) === ptyId) {
        this.forget(mark)
      }
    }
    this.carryByPty.delete(ptyId)
  }

  scan(ptyId: string, data: string): void {
    if (this.pending.size === 0) {
      return
    }
    // The previous chunk's end, so a mark split across chunks still matches.
    const text = (this.carryByPty.get(ptyId) ?? '') + data
    for (const mark of this.pending) {
      const bound = this.ptyByMark.get(mark)
      if ((bound === undefined || bound === ptyId) && text.includes(`${mark}_start`)) {
        this.pending.delete(mark)
        this.startedOnPty.set(mark, ptyId)
      }
    }
    if (this.pending.size === 0) {
      this.carryByPty.clear()
    } else {
      this.carryByPty.set(ptyId, text.slice(-(MARK_START_LENGTH - 1)))
    }
  }

  /** Only the PTY that printed the mark answers for it; any other mark or terminal is not started. */
  startedOn(mark: string, ptyId: string): boolean {
    return MARK_START.test(mark) && this.startedOnPty.get(mark) === ptyId
  }
}
