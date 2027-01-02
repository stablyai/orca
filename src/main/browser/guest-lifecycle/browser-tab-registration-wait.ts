import { webContents } from 'electron'
import { browserManager } from './manager/browser-manager'
import { onWorkspaceDocGuestRegistered } from '../document-preview/doc-preview-guest-policy'

// 3 s deferred profile init + 5 s extension startup + 3 s guest attach headroom.
const DEFAULT_TAB_REGISTRATION_TIMEOUT_MS = 11_000

// CLI commands wait for mounted guest registration; multiple startup callers may wait on one page.
const pendingTabRegistrations = new Map<string, Set<() => void>>()
const pendingWorktreeTabRegistrations = new Map<string, Set<() => void>>()
const pendingAnyTabRegistrations = new Set<() => void>()

type DropListener = (browserPageId: string, windowKey: string | null) => void
const dropListeners = new Set<DropListener>()

/** Calls back when a window drops a page: closed, or moved to another window. Registration waits go on. */
export function onBrowserPageDropped(listener: DropListener): () => void {
  dropListeners.add(listener)
  return () => void dropListeners.delete(listener)
}

export function noteBrowserPageDropped(browserPageId: string, windowKey: string | null): void {
  dropListeners.forEach((listener) => listener(browserPageId, windowKey))
}

function waitForRegistrationSet(
  registrationResolvers: Set<() => void>,
  timeoutMs: number,
  onEmpty: () => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error('Tab registration cancelled'))
  }
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      registrationResolvers.delete(resolveRegistration)
      if (registrationResolvers.size === 0) {
        onEmpty()
      }
    }
    const resolveRegistration = (): void => {
      cleanup()
      resolve()
    }
    const abort = (): void => {
      cleanup()
      reject(new Error('Tab registration cancelled'))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Tab registration timed out'))
    }, timeoutMs)
    registrationResolvers.add(resolveRegistration)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function resolvePendingRegistrations(registrationResolvers: Set<() => void> | undefined): void {
  if (!registrationResolvers) {
    return
  }
  for (const pendingResolve of registrationResolvers) {
    pendingResolve()
  }
}

export function isLiveBrowserWebContentsId(webContentsId: number | null | undefined): boolean {
  if (webContentsId == null) {
    return false
  }
  const guest = webContents.fromId(webContentsId)
  return Boolean(guest && !guest.isDestroyed())
}

function hasRegisteredTabForWorktree(worktreeId: string): boolean {
  for (const [browserPageId, webContentsId] of browserManager.getWebContentsIdByTabId()) {
    if (
      browserManager.getWorktreeIdForTab(browserPageId) === worktreeId &&
      isLiveBrowserWebContentsId(webContentsId)
    ) {
      return true
    }
  }
  return false
}

export function waitForTabRegistration(
  browserPageId: string,
  timeoutMs = DEFAULT_TAB_REGISTRATION_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<void> {
  if (isLiveBrowserWebContentsId(browserManager.getGuestWebContentsId(browserPageId))) {
    return Promise.resolve()
  }
  return waitForNextTabRegistration(browserPageId, timeoutMs, signal)
}

export function waitForNextTabRegistration(
  browserPageId: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  let registrationResolvers = pendingTabRegistrations.get(browserPageId)
  if (!registrationResolvers) {
    registrationResolvers = new Set()
    pendingTabRegistrations.set(browserPageId, registrationResolvers)
  }
  return waitForRegistrationSet(
    registrationResolvers,
    timeoutMs,
    () => {
      pendingTabRegistrations.delete(browserPageId)
    },
    signal
  )
}

export function waitForWorktreeTabRegistration(
  worktreeId: string | undefined,
  timeoutMs = DEFAULT_TAB_REGISTRATION_TIMEOUT_MS
): Promise<void> {
  if (!worktreeId) {
    return waitForAnyTabRegistration(timeoutMs)
  }
  if (hasRegisteredTabForWorktree(worktreeId)) {
    return Promise.resolve()
  }
  let registrationResolvers = pendingWorktreeTabRegistrations.get(worktreeId)
  if (!registrationResolvers) {
    registrationResolvers = new Set()
    pendingWorktreeTabRegistrations.set(worktreeId, registrationResolvers)
  }
  return waitForRegistrationSet(registrationResolvers, timeoutMs, () => {
    pendingWorktreeTabRegistrations.delete(worktreeId)
  })
}

function waitForAnyTabRegistration(timeoutMs = DEFAULT_TAB_REGISTRATION_TIMEOUT_MS): Promise<void> {
  for (const webContentsId of browserManager.getWebContentsIdByTabId().values()) {
    if (isLiveBrowserWebContentsId(webContentsId)) {
      return Promise.resolve()
    }
  }
  return waitForRegistrationSet(pendingAnyTabRegistrations, timeoutMs, () => {})
}

// Documents satisfy only page-specific tools, never CLI/agent waits for a drivable browser tab.
onWorkspaceDocGuestRegistered((browserPageId) => {
  const pendingResolves = pendingTabRegistrations.get(browserPageId)
  pendingTabRegistrations.delete(browserPageId)
  resolvePendingRegistrations(pendingResolves)
})

export function resolveTabRegistrationWaiters(browserPageId: string, worktreeId?: string): void {
  const pendingResolves = pendingTabRegistrations.get(browserPageId)
  pendingTabRegistrations.delete(browserPageId)
  resolvePendingRegistrations(pendingResolves)
  if (worktreeId) {
    const pendingWorktreeResolves = pendingWorktreeTabRegistrations.get(worktreeId)
    pendingWorktreeTabRegistrations.delete(worktreeId)
    resolvePendingRegistrations(pendingWorktreeResolves)
  }
  const pendingAnyResolves = new Set(pendingAnyTabRegistrations)
  pendingAnyTabRegistrations.clear()
  resolvePendingRegistrations(pendingAnyResolves)
}

/** Resolves once a registered page's first navigation stops, or after the timeout; never rejects. */
export function waitForTabFirstLoad(browserPageId: string, timeoutMs = 10_000): Promise<void> {
  const id = browserManager.getGuestWebContentsId(browserPageId)
  const guest = id == null ? null : webContents.fromId(id)
  // Why the URL: a guest that registered before its src applied reports '' and is not loading yet.
  if (!guest || guest.isDestroyed() || (!guest.isLoading() && guest.getURL() !== '')) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      guest.off('did-stop-loading', done)
      guest.off('destroyed', done)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    guest.on('did-stop-loading', done)
    guest.on('destroyed', done)
  })
}
