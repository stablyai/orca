import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AcpIdleWorkChange } from '../acp-dialects/acp-dialect'

// Tracks dialect-reported background work with open order so wait snapshots only clear prior keys.
export class AcpIdleWork {
  private seq = 0
  private readonly open = new BoundedMap<string, number>({ maxEntries: 512 })
  private readonly callStartedAt = new BoundedMap<string, number>({ maxEntries: 256 })

  get size(): number {
    return this.open.size
  }

  has(key: string): boolean {
    return this.open.has(key)
  }

  clear(): void {
    this.open.clear()
    this.callStartedAt.clear()
    this.seq = 0
  }

  observeCall(toolCallId: string): void {
    if (!this.callStartedAt.has(toolCallId)) {
      this.callStartedAt.set(toolCallId, this.seq)
    }
  }

  apply(toolCallId: string, change: AcpIdleWorkChange | undefined, terminal: boolean): void {
    const cutoff = this.callStartedAt.get(toolCallId) ?? this.seq
    if (change) {
      if (change.clearPrefix !== undefined) {
        for (const [key, openedAt] of this.open.entries()) {
          if (key.startsWith(change.clearPrefix) && openedAt <= cutoff) {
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
