import type { BrowserWindow } from 'electron'
import {
  accountUsageUpdateKey,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

type Listener = (
  updates: AccountUsageUpdate[],
  legacy: AccountUsageUpdate[],
  revision: number
) => void

type QueuedUsage = { update: AccountUsageUpdate; revision: number }

export class AccountUsagePublication {
  revision = 0
  private readonly listeners = new Set<Listener>()
  private readonly updates = new Map<string, QueuedUsage>()
  private readonly legacy = new Map<string, QueuedUsage>()
  private readonly desktop = new Map<string, AccountUsageUpdate>()

  get hasListeners(): boolean {
    return this.listeners.size > 0
  }

  get pending(): boolean {
    return this.updates.size > 0
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  queue(update: AccountUsageUpdate, includeLegacyStream: boolean): void {
    const key = accountUsageUpdateKey(update)
    const queued = { update, revision: ++this.revision }
    this.updates.set(key, queued)
    if (includeLegacyStream) {
      this.legacy.set(key, queued)
    }
  }

  clear(): void {
    this.updates.clear()
    this.legacy.clear()
    this.clearDesktop()
  }

  discardCoveredBySnapshot(revision: number): void {
    const covered: AccountUsageUpdate[] = []
    const coveredLegacy: AccountUsageUpdate[] = []
    for (const [key, entry] of this.updates) {
      if (entry.revision <= revision) {
        covered.push(entry.update)
        this.updates.delete(key)
      }
    }
    for (const [key, entry] of this.legacy) {
      if (entry.revision <= revision) {
        coveredLegacy.push(entry.update)
        this.legacy.delete(key)
      }
    }
    this.clearDesktop()
    if (covered.length > 0 || coveredLegacy.length > 0) {
      // Usage listeners still see updates covered by a snapshot; only renderer deltas are replaced.
      this.deliver(covered, coveredLegacy, revision)
    }
  }

  private deliver(
    updates: AccountUsageUpdate[],
    legacy: AccountUsageUpdate[],
    revision: number
  ): void {
    for (const listener of this.listeners) {
      try {
        listener(updates, legacy, revision)
      } catch {
        // One failing listener must not interrupt delivery.
      }
    }
  }

  clearDesktop(): void {
    this.desktop.clear()
  }

  publish(window: BrowserWindow | null): void {
    const revision = this.revision
    const updates = Array.from(this.updates.values(), ({ update }) => update)
    const legacy = Array.from(this.legacy.values(), ({ update }) => update)
    this.updates.clear()
    this.legacy.clear()
    this.deliver(updates, legacy, revision)
    if (window && !window.isDestroyed()) {
      for (const update of updates) {
        setAccountUsageUpdate(this.desktop, update)
      }
      this.flushDesktop(window)
    }
  }

  flushDesktop(window: BrowserWindow | null): void {
    if (
      this.desktop.size &&
      window &&
      !window.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized()
    ) {
      const updates = [...this.desktop.values()]
      this.clearDesktop()
      window.webContents.send('rateLimits:usageUpdate', updates)
    }
  }
}
