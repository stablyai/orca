export type HumanInputCaptureMetadata = {
  readonly source: 'renderer-xterm-data' | 'renderer-ime-commit' | 'cli'
  readonly exactData: string
}

export type HumanInputSettlement =
  | {
      readonly disposition: 'written'
      readonly evidence: 'synchronous-write-return' | 'transport-accepted'
      readonly exactData: string
    }
  | {
      readonly disposition: 'rejected' | 'cancelled'
      readonly evidence: 'transport-rejected' | 'producer-cancelled'
      readonly exactData: string
    }
  | {
      readonly disposition: 'unknown'
      readonly evidence: 'unverifiable'
      readonly exactData: string
    }

export type HumanInputCaptureSnapshot = {
  readonly capturedThrough: number
  readonly settledThrough: number
  readonly hasPending: boolean
  readonly appliedThrough: null
}

type CaptureRecord = {
  readonly metadata: HumanInputCaptureMetadata
  disposition: HumanInputSettlement['disposition'] | 'pending'
}

export class HumanInputCaptureLedger {
  private capturedThrough = 0
  private settledThrough = 0
  private readonly captures = new Map<number, CaptureRecord>()
  private invalidated = false

  constructor(
    readonly terminalHandle: string,
    readonly incarnationId: string
  ) {}

  capture(metadata: HumanInputCaptureMetadata): number {
    if (this.invalidated) {
      throw new Error('Human input capture ledger is invalidated')
    }
    const sequence = ++this.capturedThrough
    this.captures.set(sequence, { metadata: { ...metadata }, disposition: 'pending' })
    return sequence
  }

  settle(sequence: number, settlement: HumanInputSettlement): void {
    if (this.invalidated) {
      throw new Error('Human input capture ledger is invalidated')
    }
    const record = this.captures.get(sequence)
    if (!record || record.disposition !== 'pending') {
      this.invalidated = true
      throw new Error('Unknown or already settled human input capture')
    }
    if (record.metadata.exactData !== settlement.exactData) {
      this.invalidated = true
      throw new Error('Human input settlement data differs from captured data')
    }
    if (settlement.disposition === 'unknown') {
      this.invalidated = true
      return
    }
    record.disposition = settlement.disposition
    while (this.captures.get(this.settledThrough + 1)?.disposition !== 'pending') {
      const next = this.settledThrough + 1
      if (!this.captures.has(next)) {
        break
      }
      this.captures.delete(next)
      this.settledThrough = next
    }
  }

  writeCaptured(sequence: number, write: (exactData: string) => unknown): void {
    const record = this.captures.get(sequence)
    if (!record || record.disposition !== 'pending' || this.invalidated) {
      this.invalidated = true
      throw new Error('Unknown or already settled human input capture')
    }
    try {
      const result = write(record.metadata.exactData)
      if (result instanceof Promise) {
        this.invalidated = true
        throw new Error('Asynchronous human input write has unknown disposition')
      }
      this.settle(sequence, {
        disposition: 'written',
        evidence: 'synchronous-write-return',
        exactData: record.metadata.exactData
      })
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
      hasPending: this.settledThrough !== this.capturedThrough,
      appliedThrough: null
    }
  }
}
