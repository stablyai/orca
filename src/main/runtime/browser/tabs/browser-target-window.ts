import { BrowserPageDroppedError } from '../../../browser/browser-error'
import { onBrowserWindowReload } from '../../../browser/guest-lifecycle/browser-main-window-readiness'
import {
  onBrowserPageDropped,
  waitForTabRegistration
} from '../../../browser/guest-lifecycle/browser-tab-registration-wait'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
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
const MAX_TRANSFER_HOPS = 3

function resolveWindow(host: BrowserTargetWindowHost, target: BrowserOwnerWindowTarget) {
  const envId = !target.hostId ? remoteCliBrowserScopeController()?.environmentId : undefined
  const scoped = envId ? { ...target, hostId: toRuntimeExecutionHostId(envId) } : target
  const windowKey = host.ownerWindowKeyForBrowserTarget?.(scoped) ?? null
  return windowKey instanceof Promise
    ? windowKey.then((key) => windowForKey(host, key))
    : windowForKey(host, windowKey)
}

function windowForKey(host: BrowserTargetWindowHost, windowKey: string | null) {
  const desktop = getRuntimeDesktopSurface()
  if (windowKey === null || !desktop.windowIdOfKey) {
    return { windowId: host.getAuthoritativeWindowId(), waitMain: true }
  }
  const isMain = windowKey === MAIN_WINDOW_KEY
  const windowId = desktop.windowIdOfKey(windowKey)
  if (
    windowId !== null &&
    (isMain ? desktop.hasWindow(windowId) : desktop.hasLiveRenderer(windowId))
  ) {
    return { windowId, waitMain: isMain }
  }
  throw new Error(NO_WINDOW)
}

/** Window whose renderer handles a browser tab request; throws when the target's owning window is closed or crashed. */
function resolveBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget
): number | Promise<number> {
  const result = resolveWindow(host, target)
  return result instanceof Promise ? result.then((window) => window.windowId) : result.windowId
}

export const MIN_BROWSER_TAB_REPLY_TIMEOUT_MS = 3_000
export const MAX_BROWSER_TAB_READINESS_WAIT_MS = 7_000

type ReadyBrowserTargetWindow = {
  windowId: number
  remainingMs: number
}

/** Resolve the owning window, wait up to the readiness cap within totalTimeoutMs, and return the remaining reply budget. */
export async function resolveReadyBrowserTargetWindow(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget,
  totalTimeoutMs: number,
  options?: {
    readinessTimeoutMs?: number
    waitForMainWindowReady?: () => Promise<unknown>
  }
): Promise<ReadyBrowserTargetWindow> {
  const desktop = getRuntimeDesktopSurface()
  const startedAt = Date.now()
  const lookup = resolveWindow(host, target)
  const initial = lookup instanceof Promise ? await lookup : lookup
  const totalDeadline = startedAt + totalTimeoutMs
  const remainingTotal = () => Math.min(totalTimeoutMs, Math.max(0, totalDeadline - Date.now()))
  if (!desktop.whenBrowserTabsReady) {
    if (options?.waitForMainWindowReady && initial.waitMain) {
      await options.waitForMainWindowReady()
      const next = resolveBrowserTargetWindowId(host, target)
      return {
        windowId: next instanceof Promise ? await next : next,
        remainingMs: remainingTotal()
      }
    }
    return {
      windowId: initial.windowId,
      remainingMs: lookup instanceof Promise ? remainingTotal() : totalTimeoutMs
    }
  }
  let windowId = initial.windowId
  if (desktop.isBrowserTabsReady?.(windowId)) {
    return { windowId, remainingMs: lookup instanceof Promise ? remainingTotal() : totalTimeoutMs }
  }
  const defaultReadinessCap = Math.min(
    MAX_BROWSER_TAB_READINESS_WAIT_MS,
    Math.max(0, totalTimeoutMs - MIN_BROWSER_TAB_REPLY_TIMEOUT_MS)
  )
  const readinessBudgetMs = Math.min(
    totalTimeoutMs,
    Math.max(0, options?.readinessTimeoutMs ?? defaultReadinessCap)
  )
  const readinessDeadline = startedAt + readinessBudgetMs
  for (let hop = 0; hop < MAX_TRANSFER_HOPS; hop++) {
    const remainingReadiness = Math.min(
      readinessBudgetMs,
      Math.max(0, readinessDeadline - Date.now())
    )
    if (remainingReadiness <= 0) {
      return { windowId, remainingMs: remainingTotal() }
    }
    await desktop.whenBrowserTabsReady(windowId, remainingReadiness)
    const next = resolveBrowserTargetWindowId(host, target)
    const nextId = next instanceof Promise ? await next : next
    if (nextId === windowId || desktop.isBrowserTabsReady?.(nextId)) {
      return { windowId: nextId, remainingMs: remainingTotal() }
    }
    windowId = nextId
  }
  return { windowId, remainingMs: remainingTotal() }
}

/** Resolve the owning window and wait for its renderer to accept tab requests, following mid-wait ownership moves. */
async function resolveReadyBrowserTargetWindowId(
  host: BrowserTargetWindowHost,
  target: BrowserOwnerWindowTarget,
  timeoutMs: number,
  waitForMainWindowReady?: () => Promise<unknown>
): Promise<number> {
  return (
    await resolveReadyBrowserTargetWindow(host, target, timeoutMs, {
      readinessTimeoutMs: timeoutMs,
      waitForMainWindowReady
    })
  ).windowId
}

/** Waits for a window to register the page; a closed page rejects. `mount` asks again after a move or a reload. */
export async function waitForWindowTabRegistration(
  host: Pick<BrowserTargetWindowHost, 'ownerWindowKeyForBrowserTarget'>,
  browserPageId: string,
  mount?: () => Promise<void>
): Promise<void> {
  for (;;) {
    const drop = new AbortController()
    const stopWatchingDrops = onBrowserPageDropped((pageId, windowKey) => {
      if (pageId === browserPageId) {
        drop.abort(new BrowserPageDroppedError(pageId, windowKey))
      }
    })
    const stopWatchingReloads = mount && onBrowserWindowReload(() => void mount().catch(() => {}))
    try {
      return await waitForTabRegistration(browserPageId, undefined, drop.signal)
    } catch (error) {
      const dropped: unknown = drop.signal.reason
      if (!(dropped instanceof BrowserPageDroppedError)) {
        throw error
      }
      const target = { browserPageId, onlyListed: true }
      const windowKey = (await host.ownerWindowKeyForBrowserTarget?.(target)) ?? null
      if (windowKey === null || windowKey === dropped.windowKey) {
        throw dropped
      }
      await mount?.()
    } finally {
      stopWatchingDrops()
      stopWatchingReloads?.()
    }
  }
}

/** Window-routed browser renderer notifications and view wakeups for a command target host. */
export function createBrowserTargetWindowMessenger(
  host: BrowserTargetWindowHost,
  worktreeIdOfPage: (pageId: string) => string | undefined,
  waitForMainWindowReady: () => Promise<unknown>,
  readinessTimeoutMs: number
) {
  const send = async (
    channel: string,
    payload: unknown,
    worktreeId: string | undefined,
    id: string
  ) => {
    try {
      const target = { worktreeId: worktreeId ?? worktreeIdOfPage(id), browserPageId: id }
      const lookup = resolveBrowserTargetWindowId(host, target)
      const windowId = lookup instanceof Promise ? await lookup : lookup
      getRuntimeDesktopSurface().sendToWindow(windowId, channel, payload)
    } catch {}
  }
  return {
    activateView: async ({ worktreeId, browserPageId, hostId }: BrowserOwnerWindowTarget) => {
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
      void send(
        'browser:navigation-update',
        { browserPageId, url, title },
        undefined,
        browserPageId
      ),
    paneFocus: (worktreeId: string | undefined, browserPageId: string) =>
      void send(
        'browser:pane-focus',
        { worktreeId: worktreeId ?? null, browserPageId },
        worktreeId,
        browserPageId
      )
  }
}
