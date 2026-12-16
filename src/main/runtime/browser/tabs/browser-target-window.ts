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

const NO_WINDOW = 'No renderer window available'
const NOT_READY = 'No renderer window became ready in time'
const MAX_TRANSFER_HOPS = 3

function resolveWindow(host: BrowserTargetWindowHost, target: BrowserOwnerWindowTarget) {
  const desktop = getRuntimeDesktopSurface()
  const envId = !target.hostId ? remoteCliBrowserScopeController()?.environmentId : undefined
  const scoped = envId ? { ...target, hostId: toRuntimeExecutionHostId(envId) } : target
  const windowKey = host.ownerWindowKeyForBrowserTarget?.(scoped) ?? null
  if (windowKey === null || !desktop.windowIdOfKey) {
    return { windowId: host.getAuthoritativeWindowId(), waitMain: true }
  }
  const windowId = desktop.windowIdOfKey(windowKey)
  if (windowId !== null && desktop.hasLiveRenderer(windowId)) {
    return { windowId, waitMain: windowKey === MAIN_WINDOW_KEY }
  }
  throw new Error(NO_WINDOW)
}

/** Window whose renderer handles a browser tab request; throws when the target's owning window is closed or crashed. */
export function resolveBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget
): number {
  return resolveWindow(host, target).windowId
}

/** Resolve the owning window and wait for its renderer to accept tab requests, following mid-wait ownership moves. */
export async function resolveReadyBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget,
  timeoutMs: number,
  waitForMainWindowReady?: () => Promise<unknown>
): Promise<number> {
  const desktop = getRuntimeDesktopSurface()
  const initial = resolveWindow(host, target)
  if (!desktop.whenBrowserTabsReady) {
    if (waitForMainWindowReady && initial.waitMain) {
      await waitForMainWindowReady()
      return resolveWindow(host, target).windowId
    }
    return initial.windowId
  }
  let windowId = initial.windowId
  if (desktop.isBrowserTabsReady?.(windowId)) {
    return windowId
  }
  const deadline = Date.now() + timeoutMs
  for (let hop = 0; hop < MAX_TRANSFER_HOPS; hop++) {
    const remaining = Math.max(0, deadline - Date.now())
    if (remaining === 0) {
      throw new Error(NOT_READY)
    }
    const ready = await desktop.whenBrowserTabsReady(windowId, remaining)
    const nextId = resolveWindow(host, target).windowId
    if (nextId === windowId) {
      if (ready) {
        return nextId
      }
      throw new Error(NOT_READY)
    }
    windowId = nextId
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
        resolveWindow(host, target).windowId,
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
      const windowId = await resolveReadyBrowserTargetWindowId(
        host,
        {
          worktreeId: worktreeId ?? (browserPageId ? worktreeIdOfPage(browserPageId) : undefined),
          hostId,
          browserPageId
        },
        readinessTimeoutMs,
        waitForMainWindowReady
      )
      const ok = getRuntimeDesktopSurface().sendToWindow(windowId, 'browser:activateView', {
        ...(worktreeId ? { worktreeId } : {}),
        ...(browserPageId ? { browserPageId } : {})
      })
      if (!ok) {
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
