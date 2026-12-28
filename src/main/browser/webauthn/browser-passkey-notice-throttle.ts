type PageSyncThrottleState = {
  windowStartMs: number
  sentInWindow: number
  timer: ReturnType<typeof setTimeout> | null
}

const PASSKEY_NOTICE_SYNC_COOLDOWN_MS = 100
const NOTICE_SYNC_BURST_LIMIT = 2

export class BrowserPasskeyNoticeThrottle {
  private readonly stateByPageId = new Map<string, PageSyncThrottleState>()

  hasPendingTimer(browserPageId: string): boolean {
    return this.stateByPageId.get(browserPageId)?.timer != null
  }

  pendingPageIds(): string[] {
    const pageIds: string[] = []
    for (const [pageId, entry] of this.stateByPageId) {
      if (entry.timer) {
        pageIds.push(pageId)
      }
    }
    return pageIds
  }

  /** Returns true when the sync was deferred to a trailing timer, false when allowed now. */
  deferIfThrottled(
    browserPageId: string,
    onFlush: () => void,
    options?: { immediate?: boolean; fromTimer?: boolean }
  ): boolean {
    if (options?.immediate) {
      return false
    }
    const now = performance.now()
    let entry = this.stateByPageId.get(browserPageId)
    const elapsedMs = entry ? now - entry.windowStartMs : PASSKEY_NOTICE_SYNC_COOLDOWN_MS
    if (
      !entry ||
      elapsedMs < 0 ||
      elapsedMs >= PASSKEY_NOTICE_SYNC_COOLDOWN_MS ||
      options?.fromTimer
    ) {
      entry = { windowStartMs: now, sentInWindow: 0, timer: null }
      this.stateByPageId.set(browserPageId, entry)
      this.pruneExpired(now)
    }
    if (entry.sentInWindow >= NOTICE_SYNC_BURST_LIMIT) {
      const remainingMs = PASSKEY_NOTICE_SYNC_COOLDOWN_MS - (now - entry.windowStartMs)
      const delayMs = Math.min(PASSKEY_NOTICE_SYNC_COOLDOWN_MS, Math.max(1, remainingMs))
      entry.timer = setTimeout(() => {
        entry.timer = null
        onFlush()
      }, delayMs)
      entry.timer.unref?.()
      return true
    }
    entry.sentInWindow += 1
    return false
  }

  takePendingTimer(browserPageId: string): boolean {
    const entry = this.stateByPageId.get(browserPageId)
    if (!entry?.timer) {
      return false
    }
    clearTimeout(entry.timer)
    entry.timer = null
    return true
  }

  clear(browserPageId: string): void {
    const entry = this.stateByPageId.get(browserPageId)
    if (!entry) {
      return
    }
    if (entry.timer) {
      clearTimeout(entry.timer)
    }
    this.stateByPageId.delete(browserPageId)
  }

  clearAll(): void {
    for (const entry of this.stateByPageId.values()) {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
    }
    this.stateByPageId.clear()
  }

  private pruneExpired(now: number): void {
    if (this.stateByPageId.size <= 64) {
      return
    }
    for (const [pageId, entry] of this.stateByPageId) {
      const elapsedMs = now - entry.windowStartMs
      if (!entry.timer && (elapsedMs < 0 || elapsedMs >= PASSKEY_NOTICE_SYNC_COOLDOWN_MS)) {
        this.stateByPageId.delete(pageId)
      }
    }
  }
}
