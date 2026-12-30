import type { SpanCheck } from './stt-cpu-span-probe'

type Entry = { text: string } | { check: SpanCheck }
type HeldStream = { entries: Entry[]; stopped: boolean }

export type OrderedSttMessage =
  | { type: 'final'; streamId: string; text: string }
  | { type: 'stopped'; streamId: string }

/**
 * Holds a dictation's later text and its stop behind an earlier span still decoding on CPU. Transcript
 * consumers append finals in arrival order, so releasing them early would reorder the speech.
 */
export class SttTranscriptOrder {
  private readonly held = new Map<string, HeldStream>()
  private holdTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly emit: (message: OrderedSttMessage) => void,
    /** A stop held this long stops waiting: `onExpired` must settle the spans it waits on. */
    private readonly holdLimit: { ms: number; onExpired: () => void }
  ) {}

  awaitCheck(streamId: string, check: SpanCheck): void {
    let held = this.held.get(streamId)
    if (!held) {
      held = { entries: [], stopped: false }
      this.held.set(streamId, held)
    }
    held.entries.push({ check })
  }

  text(streamId: string, text: string): void {
    const held = this.held.get(streamId)
    if (held) {
      held.entries.push({ text })
    } else {
      this.emit({ type: 'final', streamId, text })
    }
  }

  stopped(streamId: string): void {
    const held = this.held.get(streamId)
    if (!held) {
      this.emit({ type: 'stopped', streamId })
      return
    }
    held.stopped = true
    if (!this.holdTimer) {
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null
        if (this.holdsStop()) {
          this.holdLimit.onExpired()
        }
      }, this.holdLimit.ms)
      this.holdTimer.unref?.()
    }
  }

  /** Releases everything ahead of the first span still decoding, and the stop once nothing is. */
  release(streamId: string): void {
    const held = this.held.get(streamId)
    while (held && held.entries.length > 0) {
      const entry = held.entries[0]
      if ('check' in entry && !entry.check.settled) {
        return
      }
      held.entries.shift()
      for (const text of 'check' in entry ? entry.check.texts : [entry.text]) {
        this.emit({ type: 'final', streamId, text })
        // A listener that canceled the dictation wants nothing more from it.
        if (this.held.get(streamId) !== held) {
          return
        }
      }
    }
    if (held) {
      this.forget(streamId)
      if (held.stopped) {
        this.emit({ type: 'stopped', streamId })
      }
    }
  }

  drop(streamId: string): void {
    this.forget(streamId)
  }

  private forget(streamId: string): void {
    this.held.delete(streamId)
    if (this.holdTimer && !this.holdsStop()) {
      clearTimeout(this.holdTimer)
      this.holdTimer = null
    }
  }

  private holdsStop(): boolean {
    return [...this.held.values()].some((held) => held.stopped)
  }
}
