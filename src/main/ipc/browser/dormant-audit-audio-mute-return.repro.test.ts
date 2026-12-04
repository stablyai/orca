import { describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))

vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (event: unknown, args: unknown) => unknown) =>
      mocks.handlers.set(name, handler),
    removeHandler: (name: string) => mocks.handlers.delete(name),
    on: () => {},
    removeAllListeners: () => {}
  },
  webContents: { fromId: () => null }
}))
vi.mock('../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: () => null,
    getAuthorizedGuest: () => null,
    getWorkspaceIdForPage: () => null,
    getWorktreeIdForTab: () => null,
    windowPageRows: { setTabMuted: vi.fn() }
  }
}))
vi.mock('./browser-renderer-trust', () => ({ isTrustedBrowserRenderer: () => true }))

import { registerBrowserGuestViewHandlers } from './browser-guest-view-ipc'

describe('switch-off parity: browser:setPageAudioMuted IPC contract', () => {
  it('returns false when guest is missing even if browserTabId is supplied', () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    registerBrowserGuestViewHandlers()
    const handler = mocks.handlers.get('browser:setPageAudioMuted')
    expect(handler).toBeDefined()

    const result = handler!(
      { sender: {} },
      { browserPageId: 'page-missing', muted: true, browserTabId: 'tab-1', worktreeId: 'wt-1' }
    )

    expect(result).toBe(false)
  })
})
