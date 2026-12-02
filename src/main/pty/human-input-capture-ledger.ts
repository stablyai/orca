export type HumanInputDisposition = 'pending' | 'written' | 'rejected' | 'cancelled' | 'unknown'

export type HumanInputCaptureSnapshot = {
  readonly capturedThrough: number
  readonly settledThrough: number
  readonly hasPending: boolean
}

export class HumanInputCaptureLedger {
  private capturedThrough = 0
  private settledThrough = 0
  private readonly dispositions = new Map<number, HumanInputDisposition>()
  private invalidated = false

  constructor(
    readonly terminalHandle: string,
    readonly incarnationId: string
  ) {}

  capture(): number {
    if (this.invalidated) {
      throw new Error('Human input capture ledger is invalidated')
    }
    const sequence = ++this.capturedThrough
    this.dispositions.set(sequence, 'pending')
    return sequence
  }

  settle(sequence: number, disposition: Exclude<HumanInputDisposition, 'pending'>): void {
    if (this.invalidated) {
      throw new Error('Human input capture ledger is invalidated')
    }
    if (this.dispositions.get(sequence) !== 'pending') {
      this.invalidated = true
      throw new Error('Unknown or already settled human input capture')
    }
    if (disposition === 'unknown') {
      this.invalidated = true
      return
    }
    this.dispositions.set(sequence, disposition)
    while (this.dispositions.get(this.settledThrough + 1) !== 'pending') {
      const next = this.settledThrough + 1
      if (!this.dispositions.has(next)) {
        break
      }
      this.dispositions.delete(next)
      this.settledThrough = next
    }
  }

  writeCaptured(sequence: number, write: () => unknown): void {
    if (this.dispositions.get(sequence) !== 'pending' || this.invalidated) {
      this.invalidated = true
      throw new Error('Unknown or already settled human input capture')
    }
    try {
      const result = write()
      if (result instanceof Promise) {
        this.invalidated = true
        throw new Error('Asynchronous human input write has unknown disposition')
      }
      this.settle(sequence, 'written')
    } catch (error) {
      this.invalidated = true
      throw error
    }
  }

  retire(): void {
    this.invalidated = true
  }

  readKnownWriteDisposition(
    terminalHandle: string,
    incarnationId: string
  ): HumanInputCaptureSnapshot | null {
    if (
      this.invalidated ||
      terminalHandle !== this.terminalHandle ||
      incarnationId !== this.incarnationId
    ) {
      return null
    }
    return {
      capturedThrough: this.capturedThrough,
      settledThrough: this.settledThrough,
      hasPending: this.settledThrough !== this.capturedThrough
    }
  }
}
