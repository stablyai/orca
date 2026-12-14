import { afterEach, describe, expect, it, vi } from 'vitest'

import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { browserTabCreateWindowId, createBrowserTabInRenderer } from './browser-tab-renderer-create'

const MAIN_WINDOW_ID = 1
const WORKSPACE_WINDOW_ID = 7
const WINDOW_IDS_BY_KEY: Readonly<Record<string, number>> = {
  main: MAIN_WINDOW_ID,
  'workspace-window': WORKSPACE_WINDOW_ID
}

// Records the window each request goes to; the reply itself is not part of these tests.
function installSurface(liveWindowIds: readonly number[]): { requestedWindowIds: number[] } {
  const requestedWindowIds: number[] = []
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (id) => liveWindowIds.includes(id),
    hasLiveRenderer: (id) => liveWindowIds.includes(id),
    sendToWindow: () => false,
    windowIdOfKey: (windowKey) => WINDOW_IDS_BY_KEY[windowKey] ?? null,
    requestRenderer: (windowId) => {
      requestedWindowIds.push(windowId)
      return Promise.reject(new Error('renderer reply not under test'))
    }
  })
  return { requestedWindowIds }
}

function hostWithOwner(ownerWindowKey: string | null) {
  return {
    getAuthoritativeWindowId: () => MAIN_WINDOW_ID,
    ownerWindowKeyForWorkspace: vi.fn((_worktreeId: string) => ownerWindowKey)
  }
}

describe('browserTabCreateWindowId', () => {
  afterEach(() => setRuntimeDesktopSurface(null))

  it('opens in the window that owns the workspace', () => {
    installSurface([MAIN_WINDOW_ID, WORKSPACE_WINDOW_ID])
    const host = hostWithOwner('workspace-window')
    expect(browserTabCreateWindowId(host, 'wt-1')).toBe(WORKSPACE_WINDOW_ID)
    expect(host.ownerWindowKeyForWorkspace).toHaveBeenCalledWith('wt-1')
  })

  it('falls back to the main window when the owner window has no live renderer', () => {
    installSurface([MAIN_WINDOW_ID])
    expect(browserTabCreateWindowId(hostWithOwner('workspace-window'), 'wt-1')).toBe(MAIN_WINDOW_ID)
  })

  it('uses the main window without a workspace or a known owner', () => {
    installSurface([MAIN_WINDOW_ID, WORKSPACE_WINDOW_ID])
    expect(browserTabCreateWindowId(hostWithOwner('workspace-window'), undefined)).toBe(
      MAIN_WINDOW_ID
    )
    expect(browserTabCreateWindowId(hostWithOwner(null), 'wt-1')).toBe(MAIN_WINDOW_ID)
    expect(browserTabCreateWindowId(hostWithOwner('closed-window'), 'wt-1')).toBe(MAIN_WINDOW_ID)
    expect(
      browserTabCreateWindowId({ getAuthoritativeWindowId: () => MAIN_WINDOW_ID }, 'wt-1')
    ).toBe(MAIN_WINDOW_ID)
  })
})

describe('createBrowserTabInRenderer', () => {
  afterEach(() => setRuntimeDesktopSurface(null))

  it('asks the owning window to open a tab in a workspace moved to its own window', async () => {
    const surface = installSurface([MAIN_WINDOW_ID, WORKSPACE_WINDOW_ID])
    const created = createBrowserTabInRenderer(
      hostWithOwner('workspace-window'),
      'https://example.com',
      'wt-1',
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      { direction: 'right' }
    )
    await expect(created).rejects.toThrow('renderer reply not under test')
    expect(surface.requestedWindowIds).toEqual([WORKSPACE_WINDOW_ID])
  })

  it('keeps a client-hosted tab in the main window beside its source page', async () => {
    const surface = installSurface([MAIN_WINDOW_ID, WORKSPACE_WINDOW_ID])
    const created = createBrowserTabInRenderer(
      hostWithOwner('workspace-window'),
      'https://example.com',
      'wt-1',
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      'source-page'
    )
    await expect(created).rejects.toThrow('renderer reply not under test')
    expect(surface.requestedWindowIds).toEqual([MAIN_WINDOW_ID])
  })
})
