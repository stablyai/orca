import { BoundedMap } from '#shared/collections/bounded-map'
import { UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS } from './acp-tool-background-handoff-fields'

export type AcpIdleWorkChange = {
  open?: readonly string[]
  settled?: readonly string[]
  clearPrefixes?: readonly string[]
  /** The call left work running whose end the agent never reports; a bounded hold stands in for it. */
  endsUnreported?: true
}

// Tracks dialect-reported background work with open order so wait snapshots only clear prior keys.
export class AcpIdleWork {
  private seq = 0
  private evictedMinStart: number | null = null
  private unreportedHoldUntil = 0
  /** When the last turn ended, if a message's own turn ran to its end; any other can leave work unseen. */
  turnEndedAt: number | undefined
  private readonly open = new BoundedMap<string, number>({ maxEntries: 512 })
  private readonly callStartedAt = new BoundedMap<string, number>({
    maxEntries: 256,
    onEvict: (startedAt) => {
      this.evictedMinStart =
        this.evictedMinStart === null ? startedAt : Math.min(this.evictedMinStart, startedAt)
    }
  })

  get size(): number {
    return this.open.size
  }

  holdsOnly(key: string): boolean {
    return this.open.size === 1 && this.open.has(key)
  }

  holdsUnreported = (now: number): boolean => now < this.unreportedHoldUntil

  clear(): void {
    this.open.clear()
    this.callStartedAt.clear()
    this.evictedMinStart = null
    this.unreportedHoldUntil = 0
    this.turnEndedAt = undefined
    this.seq = 0
  }

  apply(
    toolCallId: string,
    change: AcpIdleWorkChange | undefined,
    terminal: boolean,
    started: boolean,
    at: number
  ): void {
    let cutoff = this.callStartedAt.peek(toolCallId)
    if (cutoff === undefined) {
      cutoff = started ? this.seq : (this.evictedMinStart ?? this.seq)
      if (!terminal) {
        this.callStartedAt.set(toolCallId, cutoff)
      }
    }
    if (change) {
      if (change.endsUnreported) {
        this.unreportedHoldUntil = at + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS
      }
      if (change.clearPrefixes?.length) {
        for (const [key, openedAt] of this.open.entries()) {
          if (openedAt <= cutoff && change.clearPrefixes.some((prefix) => key.startsWith(prefix))) {
            this.open.delete(key)
          }
        }
      }
      for (const key of change.settled ?? []) {
        this.open.delete(key)
      }
      for (const key of change.open ?? []) {
        if (!this.open.has(key)) {
          this.open.set(key, ++this.seq)
        }
      }
    }
    if (terminal) {
      this.callStartedAt.delete(toolCallId)
    }
  }
}
