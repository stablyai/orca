import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  hasTranscriptConsumers,
  transcriptConsumers,
  type TranscriptMessage,
  type TranscriptMessageSink,
  type TranscriptReadConsumer,
  type TranscriptReadOutcome,
  type TranscriptReadStart
} from './session-transcript-consumers'

/** Cached folds and clones share one channel; each read replaces only its consumers. */
export class TranscriptMessageChannel implements TranscriptMessageSink {
  private readers: TranscriptReadConsumer[] = []
  private start: TranscriptReadStart | null = null
  private emitted = false

  private muted = false

  get active(): boolean {
    return this.readers.length > 0
  }

  beginRead(start: TranscriptReadStart): void {
    this.start = start
    this.emitted = false
    this.muted = false
    this.readers = []
    if (!hasTranscriptConsumers()) {
      return
    }
    for (const consumer of transcriptConsumers()) {
      try {
        const reader = consumer.beginRead(start)
        if (reader) {
          this.readers.push(reader)
        }
      } catch {
        // Isolate consumer failures from transcript parsing.
      }
    }
  }

  prefixReached(offset: number, digest: string): void {
    for (const reader of this.readers) {
      try {
        reader.prefixReached?.(offset, digest)
      } catch {
        // A consumer failure must never fail the session list.
      }
    }
  }

  startSnapshot(messages: readonly TranscriptMessage[]): number {
    // Other consumers still require every message.
    if (this.readers.length !== 1 || this.emitted) {
      return 0
    }
    try {
      return this.readers[0]?.startSnapshot?.(messages) ?? 0
    } catch {
      // A consumer failure must not fail the session list or publish an unproven suffix.
      this.markIncomplete()
      return 0
    }
  }

  push(message: TranscriptMessage): void {
    if (this.muted || this.readers.length === 0) {
      return
    }
    this.emitted = true
    // Drop failed consumers without finish(), preventing a cursor commit for a partial stream.
    let index = 0
    while (index < this.readers.length) {
      try {
        this.readers[index].message(message)
        index++
      } catch {
        this.readers.splice(index, 1)
      }
    }
  }

  async drain(): Promise<void> {
    throwIfAiVaultScanCancelled(this.start?.signal)
    if (this.start?.indexing) {
      await waitForAiVaultScan(
        Promise.all(this.readers.flatMap((reader) => (reader.drain ? [reader.drain()] : []))),
        this.start.signal
      )
    }
  }

  reset(): void {
    const start = this.start
    if (!start || !this.emitted) {
      return
    }
    this.finishRead({ session: null, byteOffset: 0, incomplete: true, cancelled: true })
    // Messages already withheld from a resuming consumer cannot be replayed into the restart.
    this.beginRead({ ...start, prefixOffsets: undefined })
  }

  /** Synchronously mute display-only partial lines so consumers receive them only once complete. */
  mute<T>(fn: () => T): T {
    const previous = this.muted
    this.muted = true
    try {
      return fn()
    } finally {
      this.muted = previous
    }
  }

  markIncomplete(): void {
    this.finishRead({ session: null, byteOffset: 0, incomplete: true })
  }

  finishRead(outcome: TranscriptReadOutcome): void {
    const readers = this.readers
    this.readers = []
    this.start = null
    this.emitted = false
    this.muted = false
    for (const reader of readers) {
      try {
        reader.finish(outcome)
      } catch {
        // A consumer failure must never fail the session list.
      }
    }
  }
}
