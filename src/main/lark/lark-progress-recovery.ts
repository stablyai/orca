import { capForApp, deleteForApp, pairKey, type PendingLarkProgress } from './lark-state-codec'
import { isLarkTransientError } from './lark-http-transport'

type Complete = (cotId: string, messageId: string, reason: 'done' | 'error') => Promise<void>

/** Only closure receipts survive a restart. Recovered bubbles can never issue Stop. */
export class LarkProgressRecovery {
  private readonly pending = new Map<string, PendingLarkProgress>()
  private readonly busy = new WeakSet<PendingLarkProgress>()
  constructor(private readonly changed: () => void) {}

  restore(entries: PendingLarkProgress[] = []): void {
    for (const entry of entries) {
      this.remember(entry)
    }
  }

  snapshot(): PendingLarkProgress[] {
    return [...this.pending.values()]
  }

  private remember(entry: PendingLarkProgress): void {
    this.pending.set(pairKey(entry.appId, entry.cotId), entry)
    capForApp(this.pending, entry.appId, 50, (e) => e.createdAt)
  }

  opened(appId: string, cotId: string, messageId: string): void {
    const entry: PendingLarkProgress = {
      appId,
      cotId,
      messageId,
      createdAt: Date.now(),
      reason: 'error'
    }
    this.remember(entry)
    this.busy.add(entry)
    this.changed()
  }

  closed(appId: string, cotId: string): void {
    if (this.pending.delete(pairKey(appId, cotId))) {
      this.changed()
    }
  }

  defer(appId: string, cotId: string, reason: 'done' | 'error'): void {
    const entry = this.pending.get(pairKey(appId, cotId))
    if (!entry) {
      return
    }
    this.busy.delete(entry)
    entry.reason = reason
    this.changed()
  }

  purge(appId: string): void {
    if (deleteForApp(this.pending, appId)) {
      this.changed()
    }
  }

  async retry(appId: string, complete: Complete): Promise<{ error: unknown } | null> {
    for (const entry of this.pending.values()) {
      if (entry.appId !== appId || this.busy.has(entry)) {
        continue
      }
      this.busy.add(entry)
      try {
        await complete(entry.cotId, entry.messageId, entry.reason)
      } catch (error) {
        if (isLarkTransientError(error)) {
          this.busy.delete(entry)
          return { error }
        }
      }
      this.closed(appId, entry.cotId)
    }
    return null
  }
}
