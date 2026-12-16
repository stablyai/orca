import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type {
  BrowserOwnerWindowTarget,
  RuntimeBrowserCommandHost
} from '../commands/browser-command-contracts'

export type BrowserTargetWindowHost = Pick<
  RuntimeBrowserCommandHost,
  'getAuthoritativeWindowId' | 'ownerWindowKeyForBrowserTarget'
>

export type BrowserTargetWindowResolution =
  | { kind: 'live-owner'; windowKey: string; windowId: number; isMain: boolean }
  | { kind: 'owner-unavailable'; windowKey: string; isMain: boolean }
  | { kind: 'fallback'; windowId: number }

const NO_RENDERER_WINDOW_MESSAGE = 'No renderer window available'

/** Resolve the window for a browser target without misrouting an owned workspace to an unrelated window. */
export function resolveBrowserTargetWindow(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget
): BrowserTargetWindowResolution {
  const desktop = getRuntimeDesktopSurface()
  const windowKey = host.ownerWindowKeyForBrowserTarget?.(target) ?? null
  if (windowKey === null || !desktop.windowIdOfKey) {
    return { kind: 'fallback', windowId: host.getAuthoritativeWindowId() }
  }
  const windowId = desktop.windowIdOfKey(windowKey)
  if (windowId !== null && desktop.hasLiveRenderer(windowId)) {
    return { kind: 'live-owner', windowKey, windowId, isMain: windowKey === MAIN_WINDOW_KEY }
  }
  return { kind: 'owner-unavailable', windowKey, isMain: windowKey === MAIN_WINDOW_KEY }
}

/** Window whose renderer handles a browser tab request; throws when the target's owning window is closed or crashed. */
export function resolveBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget
): number {
  const resolved = resolveBrowserTargetWindow(host, target)
  if (resolved.kind === 'owner-unavailable') {
    throw new Error(NO_RENDERER_WINDOW_MESSAGE)
  }
  return resolved.windowId
}

/** Resolve the owning window, wait for its renderer to accept tab requests, and re-resolve in case ownership moved. */
export async function resolveReadyBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget,
  timeoutMs: number
): Promise<number> {
  const desktop = getRuntimeDesktopSurface()
  const windowId = resolveBrowserTargetWindowId(host, target)
  if (!desktop.whenBrowserTabsReady) {
    return windowId
  }
  await desktop.whenBrowserTabsReady(windowId, timeoutMs)
  return resolveBrowserTargetWindowId(host, target)
}

function pageTarget(
  worktreeId: string | undefined,
  browserPageId: string | undefined,
  worktreeIdOfPage: (pageId: string) => string | undefined
): BrowserOwnerWindowTarget {
  return {
    worktreeId: worktreeId ?? (browserPageId ? worktreeIdOfPage(browserPageId) : undefined),
    browserPageId
  }
}

/** Send `browser:activateView` to the owning window, awaiting that window's browser-tab readiness first. */
export async function sendBrowserActivateViewToOwner(
  host: BrowserTargetWindowHost,
  payload: { worktreeId?: string; browserPageId?: string },
  worktreeIdOfPage: (pageId: string) => string | undefined,
  waitForMainWindowReady: () => Promise<unknown>,
  readinessTimeoutMs: number
): Promise<void> {
  const target = pageTarget(payload.worktreeId, payload.browserPageId, worktreeIdOfPage)
  let resolved = resolveBrowserTargetWindow(host, target)
  if (resolved.kind === 'owner-unavailable') {
    throw new Error(NO_RENDERER_WINDOW_MESSAGE)
  }
  const desktop = getRuntimeDesktopSurface()
  if (desktop.whenBrowserTabsReady) {
    await desktop.whenBrowserTabsReady(resolved.windowId, readinessTimeoutMs)
    resolved = resolveBrowserTargetWindow(host, target)
  } else if (resolved.kind === 'fallback' || resolved.isMain) {
    await waitForMainWindowReady()
    resolved = resolveBrowserTargetWindow(host, target)
  }
  if (
    resolved.kind === 'owner-unavailable' ||
    !desktop.sendToWindow(resolved.windowId, 'browser:activateView', payload)
  ) {
    throw new Error(NO_RENDERER_WINDOW_MESSAGE)
  }
}

/** Window-routed browser renderer notifications and view wakeups for a command target host. */
export function createBrowserTargetWindowMessenger(
  host: BrowserTargetWindowHost,
  worktreeIdOfPage: (pageId: string) => string | undefined,
  waitForMainWindowReady: () => Promise<unknown>,
  readinessTimeoutMs: number
) {
  const send = (
    channel: string,
    payload: unknown,
    worktreeId: string | undefined,
    browserPageId: string
  ) => {
    try {
      const target = pageTarget(worktreeId, browserPageId, worktreeIdOfPage)
      getRuntimeDesktopSurface().sendToWindow(
        resolveBrowserTargetWindowId(host, target),
        channel,
        payload
      )
    } catch {}
  }
  return {
    activateView: (payload: { worktreeId?: string; browserPageId?: string }) =>
      sendBrowserActivateViewToOwner(
        host,
        payload,
        worktreeIdOfPage,
        waitForMainWindowReady,
        readinessTimeoutMs
      ),
    navigation: (browserPageId: string, url: string, title: string) =>
      send('browser:navigation-update', { browserPageId, url, title }, undefined, browserPageId),
    paneFocus: (worktreeId: string | undefined, browserPageId: string) =>
      send(
        'browser:pane-focus',
        { worktreeId: worktreeId ?? null, browserPageId },
        worktreeId,
        browserPageId
      )
  }
}
