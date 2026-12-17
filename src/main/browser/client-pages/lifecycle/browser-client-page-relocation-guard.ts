import { isBlankBrowserUrl } from '../../../../shared/browser/browser-blank-page'
import {
  BROWSER_GUEST_UNLOAD_TIMEOUT_MS,
  type BrowserClientPageWakeOutcome
} from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { hasBrowserGuestUnsavedState } from '../../guest-lifecycle/manager/registration/browser-guest-unsaved-state'
import { canAttemptBrowserGuestUnload } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import {
  probeBrowserGuestBeforeUnload,
  waitForBrowserGuestUnloadIdle
} from '../../guest-lifecycle/navigation/browser-guest-unload-probe'
import type { ClientPageUnloadProbe } from './browser-client-page-free-probe'
import { awaitWithSignal } from './browser-client-page-freed-record'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

export class ExecutionTracker {
  private readonly active = new Map<string, { count: number; waiters: Set<() => void> }>()
  isActive = (id: string): boolean => this.active.has(id)
  enter(id: string): void {
    const e = this.active.get(id) ?? { count: 0, waiters: new Set<() => void>() }
    this.active.set(id, ((e.count += 1), e))
  }
  leave(id: string): void {
    const e = this.active.get(id)
    if (e && --e.count === 0) {
      this.active.delete(id)
      e.waiters.forEach((n) => n())
    }
  }
  wait(id: string, signal: AbortSignal): Promise<void> {
    const e = this.active.get(id)
    if (!e || signal.aborted) {
      return e ? awaitWithSignal(new Promise<void>(() => {}), signal) : Promise.resolve()
    }
    let notify: (() => void) | undefined
    return awaitWithSignal(new Promise<void>((r) => e.waiters.add((notify = r))), signal).finally(
      () => notify && e.waiters.delete(notify)
    )
  }
  clear = (): void => this.active.forEach((e) => (e.waiters.forEach((n) => n()), e.waiters.clear()))
}

export function isCleanDirectRelocation(guest: Electron.WebContents): boolean {
  try {
    const loadingMainFrame =
      typeof guest.isLoadingMainFrame === 'function'
        ? guest.isLoadingMainFrame()
        : guest.isLoading()
    return guest.isDestroyed() || loadingMainFrame || isBlankBrowserUrl(guest.getURL())
  } catch {
    return true
  }
}

export async function checkGuestUnsavedBeforeMove(
  guest: Electron.WebContents,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<'allow' | 'protected' | 'aborted'> {
  const budgetMs = timeoutMs ?? BROWSER_GUEST_UNLOAD_TIMEOUT_MS
  const deadline = performance.now() + budgetMs
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (guest.isDestroyed()) {
      return 'allow'
    }
    if (hasBrowserGuestUnsavedState(guest)) {
      return 'protected'
    }
    if (isCleanDirectRelocation(guest)) {
      return 'allow'
    }
    const remaining = Math.ceil(deadline - performance.now())
    if (remaining <= 0) {
      return 'protected'
    }
    if (!canAttemptBrowserGuestUnload(guest)) {
      const settled = await waitForBrowserGuestUnloadIdle(guest, signal, remaining)
      if (
        settled === 'prevented' ||
        settled === 'timed-out' ||
        hasBrowserGuestUnsavedState(guest)
      ) {
        return 'protected'
      }
      if (settled === 'aborted') {
        return 'aborted'
      }
      continue
    }
    const outcome = await probeBrowserGuestBeforeUnload(guest, { signal, timeoutMs: remaining })
    if (outcome === 'busy') {
      continue
    }
    if (outcome === 'prevented' || outcome === 'timed-out' || hasBrowserGuestUnsavedState(guest)) {
      return 'protected'
    }
    if (outcome === 'aborted') {
      if (signal?.aborted) {
        return 'aborted'
      }
      return guest.isDestroyed() || isCleanDirectRelocation(guest) ? 'allow' : 'protected'
    }
    // Allowed or uninstalled without edits: safe to relocate.
    return 'allow'
  }
  return 'protected'
}

export function cancelClientPageRelocationInProbes(
  probing: ReadonlyMap<string, ClientPageUnloadProbe>,
  browserPageId: string,
  sourceRendererId: number
): void {
  const rel = probing.get(browserPageId)?.relocation
  if (rel?.sourceRendererId === sourceRendererId) {
    rel.cancelFromSource()
  }
}

function livePagesInRenderer(
  pages: ReadonlyMap<string, BrowserClientRetainedPage>,
  rendererWebContentsId: number,
  browserPageIds?: readonly string[]
): BrowserClientRetainedPage[] {
  const candidates = browserPageIds
    ? browserPageIds
        .map((id) => pages.get(id))
        .filter((p): p is BrowserClientRetainedPage => p !== undefined)
    : [...pages.values()]
  return candidates.filter(
    (live) =>
      !live.retiring &&
      live.renderer.rendererWebContentsId === rendererWebContentsId &&
      live.renderer.isCurrent()
  )
}

export function hasSyncProtectedClientPageInHost(
  pages: ReadonlyMap<string, BrowserClientRetainedPage>,
  readGuest: ((webContentsId: number) => Electron.WebContents | undefined) | undefined,
  rendererWebContentsId: number,
  browserPageIds?: readonly string[]
): boolean {
  for (const live of livePagesInRenderer(pages, rendererWebContentsId, browserPageIds)) {
    const guest = readGuest?.(live.registration.webContentsId)
    if (guest && !guest.isDestroyed() && hasBrowserGuestUnsavedState(guest)) {
      return true
    }
  }
  return false
}

export async function hasProtectedClientPageInHost(
  pages: ReadonlyMap<string, BrowserClientRetainedPage>,
  readGuest: ((webContentsId: number) => Electron.WebContents | undefined) | undefined,
  rendererWebContentsId: number,
  browserPageIds?: readonly string[],
  signal?: AbortSignal
): Promise<boolean> {
  const guests: Electron.WebContents[] = []
  for (const live of livePagesInRenderer(pages, rendererWebContentsId, browserPageIds)) {
    const guest = readGuest?.(live.registration.webContentsId)
    if (!guest || guest.isDestroyed()) {
      continue
    }
    if (hasBrowserGuestUnsavedState(guest)) {
      return true
    }
    guests.push(guest)
  }
  if (guests.length === 0) {
    return false
  }
  // Probe all loaded guests in the closing window concurrently so one page cannot become dirty while waiting on another.
  const localAbort = new AbortController()
  const combined = signal ? AbortSignal.any([signal, localAbort.signal]) : localAbort.signal
  let foundProtected = false
  await Promise.all(
    guests.map(async (guest) => {
      const verdict = await checkGuestUnsavedBeforeMove(guest, combined, 450)
      if (verdict === 'protected') {
        foundProtected = true
        localAbort.abort()
      }
    })
  )
  return foundProtected
}

export function probeAndRelocateLivePage(input: {
  id: string
  live: BrowserClientRetainedPage
  guest: Electron.WebContents
  targetId: number
  probing: Map<string, ClientPageUnloadProbe>
  signal: AbortSignal
  isAborted: () => boolean
  isCommandBusy: () => boolean
  canCommit: () => boolean
  isOnTarget: () => boolean
  retryAfterCommand: () => Promise<BrowserClientPageWakeOutcome>
  commit: (liveUrl: string | undefined) => Promise<BrowserClientPageWakeOutcome>
}): Promise<BrowserClientPageWakeOutcome> {
  const { id, live, guest, targetId, probing } = input
  const abortController = new AbortController()
  let cancelledBySource = false
  let resolveProbe!: () => void
  const probeDone = new Promise<void>((resolve) => {
    resolveProbe = resolve
  })
  const probeEntry: ClientPageUnloadProbe = {
    promise: probeDone,
    abort: () => abortController.abort(),
    relocation: {
      targetId,
      sourceRendererId: live.renderer.rendererWebContentsId,
      cancelFromSource: () => {
        cancelledBySource = true
        abortController.abort()
      },
      outcome: Promise.resolve('unavailable')
    }
  }
  probing.set(id, probeEntry)
  const releaseProbe = (): void => {
    if (probing.get(id) === probeEntry) {
      probing.delete(id)
    }
    resolveProbe()
  }
  const run = (async (): Promise<BrowserClientPageWakeOutcome> => {
    let released = false
    const finishProbe = (): void => {
      if (!released) {
        released = true
        releaseProbe()
      }
    }
    try {
      const combined = AbortSignal.any([abortController.signal, input.signal])
      const verdict = await checkGuestUnsavedBeforeMove(guest, combined)
      if (verdict === 'protected') {
        return 'protected'
      }
      if (cancelledBySource) {
        return 'unavailable'
      }
      if (abortController.signal.aborted || input.isAborted()) {
        if (!input.isAborted() && input.isCommandBusy()) {
          finishProbe()
          return await input.retryAfterCommand()
        }
        return input.isOnTarget() ? 'woken' : 'unavailable'
      }
      if (hasBrowserGuestUnsavedState(guest)) {
        return 'protected'
      }
      if (!input.canCommit()) {
        if (!input.isAborted() && input.isCommandBusy()) {
          finishProbe()
          return await input.retryAfterCommand()
        }
        return input.isOnTarget() ? 'woken' : 'unavailable'
      }
      const liveUrl = guest.isDestroyed() ? undefined : guest.getURL()
      finishProbe()
      return await input.commit(liveUrl)
    } catch {
      return 'unavailable'
    } finally {
      finishProbe()
    }
  })()
  probeEntry.relocation!.outcome = run
  return run
}
