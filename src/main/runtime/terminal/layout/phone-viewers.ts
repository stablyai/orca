import type { PendingRestoreTimer, PendingSoftLeaverEntry } from './terminal-layout-state'

export type PhoneViewer = PendingSoftLeaverEntry['record']

/** The phones viewing each terminal, those that just left, and the desktop restores they left due. */
export class PhoneViewers {
  // subscribedAt selects the restore baseline, lastActedAt the active viewport.
  readonly subscribers = new Map<string, Map<string, PhoneViewer>>()

  // A leaving phone's record, kept ~250ms so its reconnect flashes no banner and re-reads no baseline.
  readonly softLeavers = new Map<string, PendingSoftLeaverEntry>()

  // Keyed by PTY, so one client leaving two terminals retains both timers.
  readonly restoreTimers = new Map<string, PendingRestoreTimer>()

  isActive(ptyId: string): boolean {
    const inner = this.subscribers.get(ptyId)
    return inner !== undefined && inner.size > 0
  }

  /** Subscribed, or still in its leave grace. */
  isPresent(ptyId: string, clientId: string): boolean {
    return (
      this.subscribers.get(ptyId)?.has(clientId) === true ||
      this.softLeavers.get(ptyId)?.clientId === clientId
    )
  }

  canReleasePresence(ptyId: string, clientId: string, owner: AbortSignal): boolean {
    const subscriber = this.subscribers.get(ptyId)?.get(clientId)
    return !subscriber || subscriber.presenceOwner === owner
  }

  // Late-bind a measured viewport before applying mode; initial WebView subscriptions can arrive unmeasured.
  updateViewport(ptyId: string, clientId: string, viewport: { cols: number; rows: number }): void {
    const inner = this.subscribers.get(ptyId)
    const record = inner?.get(clientId)
    if (!record) {
      return
    }
    record.viewport = viewport
  }

  noteActed(ptyId: string, clientId: string): void {
    const inner = this.subscribers.get(ptyId)
    const sub = inner?.get(clientId)
    if (sub) {
      sub.lastActedAt = Date.now()
    }
  }

  /** A departed phone's focus is reported lost by the phone still viewing, or now when none does. */
  handOverFocusReport(ptyId: string, reportFocusLost: PhoneViewer['reportFocusLost']): void {
    const survivor = this.subscribers.get(ptyId)?.values().next().value
    if (survivor) {
      survivor.reportFocusLost ??= reportFocusLost
    } else {
      reportFocusLost?.()
    }
  }

  cancelRestore(ptyId: string): void {
    const pendingRestore = this.restoreTimers.get(ptyId)
    if (pendingRestore) {
      clearTimeout(pendingRestore.timer)
      this.restoreTimers.delete(ptyId)
    }
  }

  // Switching to indefinite hold cancels pending restores for every PTY.
  cancelAllRestores(): void {
    for (const [, entry] of this.restoreTimers) {
      clearTimeout(entry.timer)
    }
    this.restoreTimers.clear()
  }

  // Reclaim/teardown revoke delayed mobile mutations and soft-leave input-floor admission.
  cancelPendingChanges(ptyId: string): void {
    this.cancelRestore(ptyId)
    const pendingSoft = this.softLeavers.get(ptyId)
    if (pendingSoft) {
      clearTimeout(pendingSoft.timer)
      this.softLeavers.delete(ptyId)
      pendingSoft.reportFocusLost?.()
    }
  }
}
