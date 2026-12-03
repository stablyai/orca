import type { BrowserWindow } from 'electron'
import {
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

type Listener = (
  updates: AccountUsageUpdate[],
  legacy: AccountUsageUpdate[],
  revision: number
) => void

export class AccountUsagePublication {
  revision = 0
  private readonly listeners = new Set<Listener>()
  private readonly updates = new Map<string, AccountUsageUpdate>()
  private readonly legacy = new Map<string, AccountUsageUpdate>()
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
    this.revision++
    setAccountUsageUpdate(this.updates, update)
    if (includeLegacyStream) {
      setAccountUsageUpdate(this.legacy, update)
    }
  }

  clear(): void {
    this.updates.clear()
    this.legacy.clear()
    this.clearDesktop()
  }

  clearDesktop(): void {
    this.desktop.clear()
  }

  publish(window: BrowserWindow | null): void {
    const revision = this.revision
    const updates = [...this.updates.values()]
    const legacy = [...this.legacy.values()]
    this.updates.clear()
    this.legacy.clear()
    for (const listener of this.listeners) {
      try {
        listener(updates, legacy, revision)
      } catch {
        // One failing listener must not interrupt delivery.
      }
    }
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
