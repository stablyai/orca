import type { BrowserWindow, WebContents } from 'electron'
import { isDebuggerHeldOnlyForViewport } from '../cdp/debugger/electron-debugger-lease'
import type { AgentBrowserBridge } from '../agent-browser/agent-browser-bridge'
import type { BrowserManager } from '../guest-lifecycle/manager/browser-manager'
import { getBrowserJavaScriptDialog } from '../guest-lifecycle/prompts/browser-javascript-dialogs'
import {
  browserGuestShowsFormPost,
  captureFreeableBrowserGuest
} from '../guest-lifecycle/browser-guest-freeing'
import { readBrowserGuestDiscardAdmission } from '../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import {
  attemptBrowserGuestUnload,
  canAttemptBrowserGuestUnload
} from '../guest-lifecycle/navigation/browser-guest-unload-policy'
import { noteBrowserPageGuestEvicted } from '../extensions/tabs-and-windows/browser-extension-unloaded-pages'
import { redactBrowserHistorySnapshot } from '../../../shared/browser/navigation/browser-history-redaction'
import { rendererPublicationThrottle } from '../../window/visibility/renderer-publication-throttle'
import { onHostMemorySample } from '../../memory/host-memory-sample-tick'
import { readSystemMemoryLevel, type SystemMemoryLevel } from '../../memory/system-memory-pressure'
import { createBrowserPageUrgentDiscard } from '../guest-lifecycle/browser-page-urgent-discard'
import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverGlobalSettings
} from '../../../shared/browser/guest-lifecycle/browser-memory-saver'

/** Serve pages follow Settings > Browser > Memory Saver: its switch and its idle hours; 0 keeps every page. */
export function memorySaverIdleMs(settings: BrowserMemorySaverGlobalSettings | undefined): number {
  const policy = readBrowserMemorySaverPolicy(settings)
  return policy.enabled ? policy.idleMs : 0
}

/** Freeing would retarget page-less commands to another page, or drop the agent's request routes,
 * HAR capture, an open dialog, the page's popups, or what desktop Memory Saver's page check keeps
 * (typed form input, a POST result, picture-in-picture, a PDF, iframes, recent sound). */
function mustKeepOffscreenPage(
  browserPageId: string,
  contents: WebContents,
  deps: {
    browserManager: Pick<BrowserManager, 'control' | 'getPopupPages'>
    bridge: Pick<AgentBrowserBridge, 'isRoutedPage' | 'holdsPageNetworkState'> | null
  }
): boolean {
  return (
    deps.browserManager.control.isAgentUsingPage(browserPageId) ||
    deps.bridge?.isRoutedPage(browserPageId) === true ||
    deps.bridge?.holdsPageNetworkState(browserPageId) === true ||
    getBrowserJavaScriptDialog(contents.id) !== null ||
    contents.isLoading?.() === true ||
    (contents.debugger.isAttached() && !isDebuggerHeldOnlyForViewport(contents)) ||
    readBrowserGuestDiscardAdmission(contents, true).protection !== 'discardable' ||
    deps.browserManager.getPopupPages().some((popup) => popup.openerBrowserPageId === browserPageId)
  )
}

const SETTING_RECHECK_MS = 60 * 60_000
// Cap live unleased offscreen renderers (matching desktop Memory Saver) while keeping a 5m floor to avoid thrash.
const MAX_RETAINED_IDLE_OFFSCREEN_PAGES = 6
const OFFSCREEN_OVERFLOW_IDLE_MIN_MS = 5 * 60_000

type IdleTrackedPage = {
  idleSince: number
  onIdle: () => void
  rearm: () => void
}

/** Fires once a page has gone the idle time without a command, capture or viewer lease. */
export class OffscreenPageIdleClock {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly untracks = new Map<string, () => void>()
  private readonly idleEntries = new Map<string, IdleTrackedPage>()
  private readonly urgent: ReturnType<typeof createBrowserPageUrgentDiscard<() => void>>
  private readonly unsubscribeMemorySamples: () => void

  // Read whenever a timer fires, so turning Memory Saver off or changing its hours applies to
  // pages already idle; while it is off, pages recheck the setting hourly.
  constructor(
    private readonly idleMs: () => number,
    private readonly now: () => number = Date.now,
    options: {
      hasActiveUnloadProbe?: () => boolean
      memoryLevel?: () => SystemMemoryLevel
      subscribeMemorySamples?: (listener: () => void) => () => void
    } = {}
  ) {
    this.urgent = createBrowserPageUrgentDiscard<() => void>({
      now: this.now,
      memoryLevel: options.memoryLevel ?? (() => readSystemMemoryLevel()),
      ready: () => this.idleMs() > 0 && !(options.hasActiveUnloadProbe?.() ?? false),
      dispatch: (pageId, onIdle) => this.triggerIdle(pageId, onIdle)
    })
    const subscribe = options.subscribeMemorySamples ?? onHostMemorySample
    this.unsubscribeMemorySamples = subscribe(() => this.urgent.sample())
  }

  track(browserPageId: string, contents: WebContents, onIdle: () => void): void {
    let idleSince = this.now()
    const arm = (): void => {
      this.clear(browserPageId)
      if (rendererPublicationThrottle.isLeased(contents)) {
        this.idleEntries.delete(browserPageId)
        this.urgent.delete(browserPageId)
        return
      }
      this.idleEntries.delete(browserPageId)
      this.idleEntries.set(browserPageId, { idleSince, onIdle, rearm: arm })
      this.urgent.set(browserPageId, onIdle, idleSince)
      this.scheduleTimer(browserPageId, idleSince, onIdle, arm)
      this.rearmOverflowingEntries(browserPageId)
    }
    const stopObserving = rendererPublicationThrottle.observe(contents, (leased) => {
      if (leased) {
        this.clear(browserPageId)
        this.idleEntries.delete(browserPageId)
        this.urgent.delete(browserPageId)
      } else {
        idleSince = this.now()
        arm()
      }
    })
    const navigated = (): void => {
      // A refused unload stays idle until navigation or another publication lease.
      if (!this.timers.has(browserPageId)) {
        idleSince = this.now()
        arm()
      }
    }
    contents.on('did-navigate', navigated)
    this.untracks.set(browserPageId, () => {
      stopObserving()
      this.clear(browserPageId)
      this.idleEntries.delete(browserPageId)
      this.urgent.delete(browserPageId)
      if (!contents.isDestroyed()) {
        contents.off('did-navigate', navigated)
      }
    })
    arm()
  }

  /** Starts the idle time over, as when a page that could not be freed is checked again. */
  restart(browserPageId: string, contents: WebContents, onIdle: () => void): void {
    this.untrack(browserPageId)
    this.track(browserPageId, contents, onIdle)
  }

  isWaiting(browserPageId: string): boolean {
    return this.timers.has(browserPageId)
  }

  untrack(browserPageId: string): void {
    this.untracks.get(browserPageId)?.()
    this.untracks.delete(browserPageId)
  }

  dispose(): void {
    this.unsubscribeMemorySamples()
    this.urgent.dispose()
    for (const browserPageId of this.untracks.keys()) {
      this.untrack(browserPageId)
    }
    this.idleEntries.clear()
  }

  private isOverflowing(browserPageId: string): boolean {
    if (this.idleEntries.size <= MAX_RETAINED_IDLE_OFFSCREEN_PAGES) {
      return false
    }
    const ordered = [...this.idleEntries.entries()].sort((a, b) => a[1].idleSince - b[1].idleSince)
    const overflowCount = ordered.length - MAX_RETAINED_IDLE_OFFSCREEN_PAGES
    for (let i = 0; i < overflowCount; i += 1) {
      if (ordered[i][0] === browserPageId) {
        return true
      }
    }
    return false
  }

  private effectiveIdleMs(browserPageId: string, baseIdleMs: number): number {
    if (baseIdleMs <= 0 || !this.isOverflowing(browserPageId)) {
      return baseIdleMs
    }
    return Math.min(baseIdleMs, OFFSCREEN_OVERFLOW_IDLE_MIN_MS)
  }

  private scheduleTimer(
    browserPageId: string,
    idleSince: number,
    onIdle: () => void,
    rearm: () => void
  ): void {
    const idleMs = this.effectiveIdleMs(browserPageId, this.idleMs())
    const remaining = idleMs > 0 ? idleSince + idleMs - this.now() : SETTING_RECHECK_MS
    if (idleMs > 0 && remaining <= 0) {
      this.triggerIdle(browserPageId, onIdle)
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(browserPageId)
      rearm()
    }, remaining)
    timer.unref?.()
    this.timers.set(browserPageId, timer)
  }

  private rearmOverflowingEntries(excludePageId: string): void {
    const baseIdleMs = this.idleMs()
    if (baseIdleMs <= 0 || this.idleEntries.size <= MAX_RETAINED_IDLE_OFFSCREEN_PAGES) {
      return
    }
    const ordered = [...this.idleEntries.entries()].sort((a, b) => a[1].idleSince - b[1].idleSince)
    const overflowCount = ordered.length - MAX_RETAINED_IDLE_OFFSCREEN_PAGES
    for (let i = 0; i < overflowCount; i += 1) {
      const [pageId, entry] = ordered[i]
      if (pageId === excludePageId || !this.timers.has(pageId)) {
        continue
      }
      this.clear(pageId)
      this.scheduleTimer(pageId, entry.idleSince, entry.onIdle, entry.rearm)
    }
  }

  private triggerIdle(browserPageId: string, onIdle: () => void): void {
    this.clear(browserPageId)
    this.idleEntries.delete(browserPageId)
    this.urgent.delete(browserPageId)
    onIdle()
  }

  private clear(browserPageId: string): void {
    const timer = this.timers.get(browserPageId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.timers.delete(browserPageId)
    }
  }
}

export type OffscreenFreedPage = {
  worktreeId: string
  entries: Electron.NavigationEntry[]
  index: number
}

export function abortOffscreenUnloadProbe(
  unloadProbes: Map<string, AbortController>,
  browserPageId: string
): void {
  const controller = unloadProbes.get(browserPageId)
  if (controller) {
    unloadProbes.delete(browserPageId)
    controller.abort()
  }
}

export function abortAllOffscreenUnloadProbes(unloadProbes: Map<string, AbortController>): void {
  for (const controller of unloadProbes.values()) {
    controller.abort()
  }
  unloadProbes.clear()
}

export function probeOffscreenPageIdleFree(input: {
  browserPageId: string
  worktreeId: string
  win: BrowserWindow
  onIdle: () => void
  isCurrent: () => boolean
  isEnabled: () => boolean
  isSaved: ((page: { browserPageId: string; worktreeId: string }) => boolean) | undefined
  browserManager: Pick<BrowserManager, 'control' | 'getPopupPages'>
  bridge: Pick<AgentBrowserBridge, 'isRoutedPage' | 'holdsPageNetworkState'> | null
  freedPages: Map<string, OffscreenFreedPage>
  unloadProbes: Map<string, AbortController>
  idleClock: OffscreenPageIdleClock
  releasePage: (browserPageId: string) => void
}): void {
  const { browserPageId, worktreeId, win, onIdle, isSaved } = input
  if (
    !input.isCurrent() ||
    win.isDestroyed() ||
    input.unloadProbes.has(browserPageId) ||
    !canAttemptBrowserGuestUnload(win.webContents)
  ) {
    return
  }
  if (!isSaved) {
    input.idleClock.restart(browserPageId, win.webContents, onIdle)
    return
  }
  const guest = win.webContents
  const canClose = (): boolean =>
    input.isCurrent() &&
    input.isEnabled() &&
    !win.isDestroyed() &&
    win.webContents === guest &&
    !input.idleClock.isWaiting(browserPageId) &&
    !rendererPublicationThrottle.isLeased(guest) &&
    isSaved({ browserPageId, worktreeId }) &&
    !mustKeepOffscreenPage(browserPageId, guest, {
      browserManager: input.browserManager,
      bridge: input.bridge
    }) &&
    !browserGuestShowsFormPost(guest)
  if (!canClose()) {
    input.idleClock.restart(browserPageId, win.webContents, onIdle)
    return
  }
  let entries: Electron.NavigationEntry[]
  let index: number
  const controller = new AbortController()
  input.unloadProbes.set(browserPageId, controller)
  let committed = false
  const restart = (): void => {
    if (input.isCurrent() && !win.isDestroyed()) {
      input.idleClock.restart(browserPageId, guest, onIdle)
    }
  }
  void attemptBrowserGuestUnload(guest, {
    signal: controller.signal,
    onRetryableAbort: restart,
    prepare: (signal) =>
      captureFreeableBrowserGuest(guest, signal, () => {
        const history = guest.navigationHistory
        entries = redactBrowserHistorySnapshot(history.getAllEntries())
        index = history.getActiveIndex()
        return true
      }),
    canClose,
    onDestroyed: () => {
      if (!input.isCurrent()) {
        return
      }
      committed = true
      // Tabs closed while freed never come back through this backend; drop their history here.
      for (const [pageId, page] of input.freedPages) {
        if (!isSaved({ browserPageId: pageId, worktreeId: page.worktreeId })) {
          input.freedPages.delete(pageId)
        }
      }
      input.freedPages.set(browserPageId, { worktreeId, entries, index })
      // Downloads outlive the page, as they do when its renderer dies.
      input.releasePage(browserPageId)
    }
  }).then((outcome) => {
    if (input.unloadProbes.get(browserPageId) === controller) {
      input.unloadProbes.delete(browserPageId)
    }
    if (outcome === 'destroyed' && committed) {
      noteBrowserPageGuestEvicted(browserPageId)
    }
    if (outcome === 'failed') {
      restart()
    }
  })
}
