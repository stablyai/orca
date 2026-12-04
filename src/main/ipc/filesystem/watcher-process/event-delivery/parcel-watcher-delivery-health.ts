import type { WatcherProcessCrashFuse } from '../supervision/parcel-watcher-crash-fuse'
import {
  CANARY_STALL_BACKOFF_INITIAL_MS,
  CANARY_STALL_BACKOFF_MAX_MS,
  type WatcherDeliveryHealth
} from './parcel-watcher-delivery-canary'
import type { WatcherProcessSubscriptionRecord } from '../parcel-watcher-process-subscription'
import type { WatcherToHostMessage } from '../parcel-watcher-process-protocol'

/** Rescan roots during OS event stalls with backoff, then once on recovery; the child keeps its streams. */
export class WatcherDeliveryHealthMonitor {
  private timer: ReturnType<typeof setTimeout> | null = null
  private stalled = false
  // Only the current, non-disposed child's reports count.
  private active = false

  // Told when OS event delivery stalls and when the stall ends (recovery, child gone, dispose).
  private onStallChange: ((stalled: boolean) => void) | undefined

  constructor(
    private readonly records: Map<number, WatcherProcessSubscriptionRecord>,
    private readonly crashFuse: WatcherProcessCrashFuse
  ) {}

  childStarted(onStallChange?: (stalled: boolean) => void): void {
    this.reset()
    this.onStallChange = onStallChange
    this.active = true
    this.crashFuse.noteChildStarted()
  }

  observe(message: WatcherToHostMessage, eventAsProof = false): void {
    if (message.op === 'delivery-health') {
      this.update(message.state)
    } else if (eventAsProof && message.op === 'events' && message.events.length) {
      this.crashFuse.recordDeliveryHealth('healthy')
    }
  }

  update(state: WatcherDeliveryHealth): void {
    if (!this.active) {
      return
    }
    this.crashFuse.recordDeliveryHealth(state)
    if (state === 'stalled') {
      if (!this.stalled) {
        this.stalled = true
        this.schedule(CANARY_STALL_BACKOFF_INITIAL_MS)
        this.onStallChange?.(true)
      }
      return
    }
    // 'healthy' or 'unknown' (canary disarmed): either way the stall is over.
    if (this.stalled) {
      this.reset()
      this.rescanLive()
    }
  }

  /** The child is gone; crash recovery resyncs records through onInterruption. */
  reset(): void {
    if (this.stalled) {
      this.onStallChange?.(false)
    }
    this.stalled = false
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  dispose(): void {
    this.reset()
    this.active = false
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.rescanLive() === 0) {
        this.reset()
        return
      }
      this.schedule(Math.min(delayMs * 2, CANARY_STALL_BACKOFF_MAX_MS))
    }, delayMs)
    this.timer.unref?.()
  }

  private rescanLive(): number {
    const live = Array.from(this.records.values()).filter(
      (record) => !record.pendingSubscribe && !record.interrupted
    )
    for (const record of live) {
      record.hooks.onOverflow?.()
    }
    return live.length
  }
}
