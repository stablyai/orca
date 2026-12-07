import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AcpIdleWorkChange } from '../acp-dialects/acp-dialect'

// Tracks dialect-reported background work with open order so wait snapshots only clear prior keys.
export class AcpIdleWork {
  private seq = 0
  private evictedMinStart: number | null = null
  private readonly open = new BoundedMap<string, number>({ maxEntries: 512 })
  private readonly deadlines = new BoundedMap<string, number>({ maxEntries: 512 })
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

  hasActive(now = Date.now()): boolean {
    this.pruneExpired(now)
    return this.open.size > 0
  }

  activeIds(now = Date.now()): string[] {
    this.pruneExpired(now)
    return this.open.keys()
  }

  clear(): void {
    this.open.clear()
    this.deadlines.clear()
    this.callStartedAt.clear()
    this.evictedMinStart = null
    this.seq = 0
  }

  apply(
    toolCallId: string,
    change: AcpIdleWorkChange | undefined,
    terminal: boolean,
    started = false
  ): void {
    let cutoff = this.callStartedAt.peek(toolCallId)
    if (cutoff === undefined) {
      cutoff = started ? this.seq : (this.evictedMinStart ?? this.seq)
      if (!terminal) {
        this.callStartedAt.set(toolCallId, cutoff)
      }
    }
    if (change) {
      this.applyChange(change, cutoff)
    }
    if (terminal) {
      this.callStartedAt.delete(toolCallId)
    }
  }

  applyNotification(change: AcpIdleWorkChange | undefined): void {
    if (!change) {
      return
    }
    this.applyChange(change, this.seq)
  }

  private applyChange(change: AcpIdleWorkChange, cutoff: number): void {
    if (change.runningSnapshot !== undefined) {
      const running = new Set(change.runningSnapshot)
      for (const [key, openedAt] of this.open.entries()) {
        if (openedAt <= cutoff && !running.has(key)) {
          this.deleteKey(key)
        }
      }
    }
    if (change.clearPrefixes?.length) {
      for (const [key, openedAt] of this.open.entries()) {
        if (openedAt <= cutoff && change.clearPrefixes.some((prefix) => key.startsWith(prefix))) {
          this.deleteKey(key)
        }
      }
    }
    for (const key of change.settled ?? []) {
      this.deleteKey(key)
    }
    for (const key of change.open ?? []) {
      if (!this.open.has(key)) {
        this.open.set(key, ++this.seq)
      }
      const deadline = change.deadlines?.[key]
      if (deadline !== undefined) {
        this.deadlines.set(key, deadline)
      }
    }
  }

  private deleteKey(key: string): void {
    this.open.delete(key)
    this.deadlines.delete(key)
  }

  private pruneExpired(now: number): void {
    for (const [key, expiresAt] of this.deadlines.entries()) {
      if (now >= expiresAt) {
        this.deleteKey(key)
      }
    }
  }
}
