import { createKeyedTrailingEdgeCoalescer } from '../../../../runtime/client/events/keyed-trailing-edge-coalescer'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { WindowPageRows } from '../window-page-rows'

/** Republishes the session row of a page whose guest changed: a server page's, or a window page's. */
export class BrowserGuestStateNotices {
  private listener: ((worktreeId: string) => void) | null = null
  // Title and spinner churn on offscreen pages publishes at most about once a second.
  private readonly coalescer = createKeyedTrailingEdgeCoalescer(
    (webContentsId) => this.guestChanged(Number(webContentsId)),
    { flushMs: 250, maxWaitMs: 1000 }
  )

  constructor(
    private readonly guests: Pick<
      BrowserGuestLookup,
      'owningPageId' | 'worktreeIdByPageId' | 'isListedAsServerPage'
    >,
    private readonly windowPageRows: Pick<WindowPageRows, 'changed' | 'observed'>
  ) {}

  setListener(listener: ((worktreeId: string) => void) | null): void {
    this.listener = listener
  }

  /** Whether anything reads this guest's row. */
  isRowRead(webContentsId: number): boolean {
    return this.guests.isListedAsServerPage(webContentsId) || this.windowPageRows.observed
  }

  guestChangedSoon(webContentsId: number): void {
    this.coalescer.schedule(String(webContentsId))
  }

  guestChanged(webContentsId: number): void {
    this.coalescer.cancel(String(webContentsId))
    const browserPageId = this.guests.owningPageId(webContentsId)
    const worktreeId = browserPageId ? this.guests.worktreeIdByPageId.get(browserPageId) : null
    if (!worktreeId) {
      return
    }
    if (this.guests.isListedAsServerPage(webContentsId)) {
      this.worktreeChanged(worktreeId)
      return
    }
    this.windowPageRows.changed(worktreeId)
  }

  worktreeChanged(worktreeId: string): void {
    // Isolate listener exceptions from Electron event dispatch.
    try {
      this.listener?.(worktreeId)
    } catch (error) {
      console.error('[browser-manager] browserGuestStateChanged listener failed', error)
    }
  }
}
