import type { Readable } from 'node:stream'
import type { NdjsonRejectedRecord } from '../../shared/json-stream/main-process-ndjson-framer'

/** Lines handed on before any reader claimed them; past this, acks follow what was handed on. */
const MAX_UNCLAIMED_LINES = 4_096

/**
 * The stream hook a record reader calls so a relay acks only what the chat actually took: a
 * paused reader (a journal drain) leaves lines in the stream or its framer, and a crash then must
 * replay them. A reader that never claims keeps acks on what was handed on.
 */
export type ProviderRelayRecordTaking = {
  claim: () => void
  taken: () => void
  /** The reader dropped lines without a record each, so its count no longer lines up. */
  uncounted: () => void
  /** The reader stopped for good, so nothing may wait for it to take what comes after. */
  stopped?: () => void
  /** The daemon seq of the record the reader is handling now; null when the count can't say. */
  seq?: () => number | null
}

/**
 * A framer's record callbacks, counted against a relayed stream's `relayRecords` (claimed now), so
 * its acks never pass a record the reader hasn't handled. A plain stream's callbacks are unchanged.
 */
export function countedRelayRecords(
  stream: Pick<Readable, 'on'> & { relayRecords?: ProviderRelayRecordTaking },
  onRecord: (record: unknown, line: string) => void,
  onRejected: (rejected: NdjsonRejectedRecord) => void
): {
  /** `lines`: how many read lines the record stands for (a merged run is one record). */
  onRecord: (record: unknown, line: string, lines?: number) => void
  onRejected: typeof onRejected
  /** For a reader that detaches from the stream before its agent exits. */
  stopped: () => void
} {
  const records = stream.relayRecords
  if (!records) {
    return { onRecord, onRejected, stopped: () => {} }
  }
  records.claim()
  return {
    stopped: () => records.stopped?.(),
    onRecord: (record, line, lines = 1) => {
      try {
        onRecord(record, line)
      } finally {
        for (let taken = 0; taken < lines; taken++) {
          records.taken()
        }
      }
    },
    onRejected: (rejected) => {
      try {
        onRejected(rejected)
      } finally {
        if (rejected.kind === 'line-too-long' && rejected.droppedCompleteRecords) {
          records.uncounted()
        } else {
          records.taken()
        }
      }
    }
  }
}

/** Which seq the consumer has taken, one entry per line handed on and not yet taken. */
export class RelayedProviderConsumption {
  private mode: 'unclaimed' | 'claimed' | 'off' = 'unclaimed'
  /** The seq covered once each queued line is taken; `head` is the next one the reader takes. */
  private readonly after: number[] = []
  /** Each queued line's own seq; a cursor-only push moves `after`, never these. */
  private readonly lineSeqs: number[] = []
  private head = 0
  private consumed = 0
  private readerStopped = false
  private readonly caughtUp = new Set<() => void>()

  constructor(private readonly onTaken: () => void) {}

  readonly taking: ProviderRelayRecordTaking = {
    seq: () => (this.mode === 'claimed' ? (this.lineSeqs[this.head] ?? null) : null),
    claim: () => {
      if (this.mode === 'unclaimed') {
        this.mode = 'claimed'
      }
    },
    uncounted: () => {
      this.mode = 'off'
      this.reset(0)
      this.onTaken()
    },
    stopped: () => {
      this.readerStopped = true
      this.notifyCaughtUp()
    },
    taken: () => {
      if (this.head < this.after.length) {
        this.consumed = Math.max(this.consumed, this.after[this.head++]!)
        if (this.head > 1_024 && this.head * 2 > this.after.length) {
          this.after.splice(0, this.head)
          this.lineSeqs.splice(0, this.head)
          this.head = 0
        }
        this.onTaken()
      }
      this.notifyCaughtUp()
    }
  }

  /** Settles once a claiming reader has taken every line handed on, or takes no more (at once if
   *  none claims). */
  allTaken(signal?: AbortSignal): Promise<void> {
    if (this.nothingToTake || signal?.aborted) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const done = () => {
        this.caughtUp.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      this.caughtUp.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  private get nothingToTake(): boolean {
    return this.mode !== 'claimed' || this.readerStopped || this.head === this.after.length
  }

  private notifyCaughtUp(): void {
    if (this.nothingToTake) {
      this.caughtUp.forEach((done) => done())
    }
  }

  reset(seq: number): void {
    this.after.length = 0
    this.lineSeqs.length = 0
    this.head = 0
    this.consumed = seq
    this.notifyCaughtUp()
  }

  /** A line (or, with `line` false, only the cursor) went onto the stream; `seq` is the cursor now. */
  pushed(line: boolean, seq: number): void {
    if (this.mode === 'off') {
      return
    }
    if (line) {
      this.after.push(seq)
      this.lineSeqs.push(seq)
    } else if (this.head === this.after.length) {
      this.consumed = Math.max(this.consumed, seq)
    } else {
      this.after[this.after.length - 1] = seq
    }
    if (this.mode === 'unclaimed' && this.after.length - this.head > MAX_UNCLAIMED_LINES) {
      this.mode = 'off'
      this.reset(0)
    }
  }

  /** The highest seq acks may cover: what was taken, or everything handed on if no reader claims. */
  upTo(pushedSeq: number): number {
    return this.mode === 'claimed' ? Math.min(this.consumed, pushedSeq) : pushedSeq
  }
}
