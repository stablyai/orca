import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/tmp', isReady: () => false, userAgentFallback: 'Chrome/140' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: () => null }
}))

import { BrowserManager } from '../browser-manager'

class TestPopupEventManager extends BrowserManager {
  readonly sent: { browserTabId: string; event: unknown }[] = []

  attachPolicy(guestId: number): void {
    this.policyAttachedGuestIds.add(guestId)
  }

  retireGuest(guestId: number): void {
    this.policyAttachedGuestIds.delete(guestId)
    this.tabIdByWebContentsId.delete(guestId)
    this.pendingPopupEventsByGuestId.delete(guestId)
  }

  emitPopupEvent(guestId: number, origin: string): void {
    this.forwardOrQueuePopupEvent(guestId, { origin, action: 'opened-external' })
  }

  flush(browserTabId: string, guestId: number): void {
    this.flushPendingPopupEvents(browserTabId, guestId)
  }

  pendingCount(guestId: number): number {
    return this.pendingPopupEventsByGuestId.get(guestId)?.length ?? 0
  }

  protected override sendPopupEvent(
    browserTabId: string,
    event: Parameters<BrowserManager['sendPopupEvent']>[1]
  ): void {
    this.sent.push({ browserTabId, event })
  }
}

describe('BrowserManagerEventForwarding popup event teardown guard', () => {
  it('queues popup events while policy is attached and drops late async events after teardown', () => {
    const manager = new TestPopupEventManager()

    manager.attachPolicy(42)
    manager.emitPopupEvent(42, 'https://example.com')
    expect(manager.pendingCount(42)).toBe(1)

    manager.flush('tab-1', 42)
    expect(manager.pendingCount(42)).toBe(0)
    expect(manager.sent).toEqual([
      {
        browserTabId: 'tab-1',
        event: { origin: 'https://example.com', action: 'opened-external' }
      }
    ])

    // Simulate guest teardown before an async openPopupInSystemBrowser callback resolves.
    manager.retireGuest(42)
    manager.emitPopupEvent(42, 'https://late.example.com')
    expect(manager.pendingCount(42)).toBe(0)
    expect(manager.sent).toHaveLength(1)
  })
})
