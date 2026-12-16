import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { remoteCliBrowserScopeController } from '../../desktop-browser-bridge/remote-cli-browser-scope'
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

const NO_WINDOW = 'No renderer window available'
const NOT_READY = 'No renderer window became ready in time'
const MAX_TRANSFER_HOPS = 3

/** Resolve the window for a browser target without misrouting an owned workspace to an unrelated window. */
export function resolveBrowserTargetWindow(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget
): BrowserTargetWindowResolution {
  const desktop = getRuntimeDesktopSurface()
  const envId = !target.hostId ? remoteCliBrowserScopeController()?.environmentId : undefined
  const scoped = envId ? { ...target, hostId: toRuntimeExecutionHostId(envId) } : target
  const windowKey = host.ownerWindowKeyForBrowserTarget?.(scoped) ?? null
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
    throw new Error(NO_WINDOW)
  }
  return resolved.windowId
}

/** Resolve the owning window and wait for its renderer to accept tab requests, following mid-wait ownership moves. */
export async function resolveReadyBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget,
  timeoutMs: number,
  waitForMainWindowReady?: () => Promise<unknown>
): Promise<number> {
  const desktop = getRuntimeDesktopSurface()
  const resolved = resolveBrowserTargetWindow(host, target)
  if (resolved.kind === 'owner-unavailable') {
    throw new Error(NO_WINDOW)
  }
  if (!desktop.whenBrowserTabsReady) {
    if (waitForMainWindowReady && (resolved.kind === 'fallback' || resolved.isMain)) {
      await waitForMainWindowReady()
      return resolveBrowserTargetWindowId(host, target)
    }
    return resolved.windowId
  }
  let windowId = resolved.windowId
  const deadline = Date.now() + timeoutMs
  // 0ms is an immediate status check (see whenBrowserWindowReady): true only if the window
  // already accepts tab requests. Re-resolving keeps a second ownership move from being
  // accepted blindly; resolveBrowserTargetWindowId still refuses an unavailable owner.
  const isReadyOwnerNow = async (candidateWindowId: number): Promise<boolean> =>
    (await desktop.whenBrowserTabsReady(candidateWindowId, 0)) &&
    resolveBrowserTargetWindowId(host, target) === candidateWindowId
  for (let hop = 0; hop < MAX_TRANSFER_HOPS; hop++) {
    const remaining = Math.max(0, deadline - Date.now())
    if (remaining === 0) {
      // The previous owner's wait may have consumed the deadline after ownership moved to
      // an already-ready window: check that owner now instead of failing without looking.
      if (await isReadyOwnerNow(windowId)) {
        return windowId
      }
      throw new Error(NOT_READY)
    }
    const ready = await desktop.whenBrowserTabsReady(windowId, remaining)
    const nextId = resolveBrowserTargetWindowId(host, target)
    if (nextId === windowId) {
      if (!ready) {
        throw new Error(NOT_READY)
      }
      return nextId
    }
    windowId = nextId
  }
  // The last hop transferred ownership again: the new owner was never waited on, so accept
  // it only when it is already ready (still without extending the deadline).
  if (await isReadyOwnerNow(windowId)) {
    return windowId
  }
  throw new Error(NOT_READY)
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
    pageId: string
  ) => {
    try {
      const target = { worktreeId: worktreeId ?? worktreeIdOfPage(pageId), browserPageId: pageId }
      getRuntimeDesktopSurface().sendToWindow(
        resolveBrowserTargetWindowId(host, target),
        channel,
        payload
      )
    } catch {}
  }
  return {
    activateView: async ({
      worktreeId,
      browserPageId,
      hostId
    }: {
      worktreeId?: string
      browserPageId?: string
      hostId?: ExecutionHostId
    }): Promise<void> => {
      const target = {
        worktreeId: worktreeId ?? (browserPageId ? worktreeIdOfPage(browserPageId) : undefined),
        hostId,
        browserPageId
      }
      const windowId = await resolveReadyBrowserTargetWindowId(
        host,
        target,
        readinessTimeoutMs,
        waitForMainWindowReady
      )
      const payload = {
        ...(worktreeId ? { worktreeId } : {}),
        ...(browserPageId ? { browserPageId } : {})
      }
      if (!getRuntimeDesktopSurface().sendToWindow(windowId, 'browser:activateView', payload)) {
        throw new Error(NO_WINDOW)
      }
    },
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
