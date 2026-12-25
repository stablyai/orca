import type { BrowserAgentCursorEvent } from '../../../../../shared/browser/automation/browser-agent-activity-contract'
import { PENDING_CURSOR_MAX_AGE_MS } from '@/lib/browser/agent-activity/browser-agent-cursor-staging'

type DeferredPoint = {
  event: BrowserAgentCursorEvent
  receivedAt: number
}

export type DeferredCursorReplay = {
  defer: (event: BrowserAgentCursorEvent, receivedAt?: number) => void
  retryNow: () => void
  clear: () => void
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/**
 * Watches a host/page until the page element mounts and becomes measurable (for example, when a
 * remote browser's first screencast <img> mounts), then replays the current activity point once
 * with its press intact only while still fresh.
 */
export function createDeferredCursorReplay(args: {
  isActive: () => boolean
  getPageElement: () => HTMLElement | null
  getHost: () => HTMLElement | null
  tryShow: (event: BrowserAgentCursorEvent) => boolean
}): DeferredCursorReplay {
  let pending: DeferredPoint | null = null
  let hostObserver: MutationObserver | null = null
  let observedHost: HTMLElement | null = null
  let pageResizeObserver: ResizeObserver | null = null
  let observedPage: HTMLElement | null = null
  let cleanupImageLoad: (() => void) | null = null
  let cleanupVisibility: (() => void) | null = null
  let retryRaf: number | null = null

  const disconnectWatchers = (): void => {
    hostObserver?.disconnect()
    hostObserver = null
    observedHost = null
    pageResizeObserver?.disconnect()
    pageResizeObserver = null
    observedPage = null
    cleanupImageLoad?.()
    cleanupImageLoad = null
    cleanupVisibility?.()
    cleanupVisibility = null
    if (retryRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(retryRaf)
    }
    retryRaf = null
  }

  const clear = (): void => {
    pending = null
    disconnectWatchers()
  }

  const syncWatchers = (initial = false): void => {
    if (!pending) {
      return
    }
    const host = args.getHost()
    if (!host) {
      if (initial) {
        scheduleRetry()
      }
      return
    }
    const pageEl = args.getPageElement()
    if (!pageEl && typeof MutationObserver === 'function' && observedHost !== host) {
      hostObserver?.disconnect()
      observedHost = host
      hostObserver = new MutationObserver(() => attemptReplay())
      hostObserver.observe(host, { childList: true, subtree: true })
    }
    if (pageEl && observedPage !== pageEl) {
      hostObserver?.disconnect()
      hostObserver = null
      observedHost = null
      pageResizeObserver?.disconnect()
      cleanupImageLoad?.()
      observedPage = pageEl
      if (typeof ResizeObserver === 'function') {
        pageResizeObserver = new ResizeObserver(() => attemptReplay())
        pageResizeObserver.observe(pageEl)
      }
      if (typeof HTMLImageElement !== 'undefined' && pageEl instanceof HTMLImageElement) {
        const onLoad = (): void => attemptReplay()
        pageEl.addEventListener('load', onLoad)
        cleanupImageLoad = () => pageEl.removeEventListener('load', onLoad)
      }
    }
    if (!cleanupVisibility && typeof document !== 'undefined') {
      const onVisibilityChange = (): void => {
        if (document.visibilityState === 'visible') {
          attemptReplay()
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      cleanupVisibility = () => document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  const attemptReplay = (): void => {
    if (!pending || !args.isActive()) {
      clear()
      return
    }
    const current = pending
    const stillFreshPress =
      current.event.press && nowMs() - current.receivedAt <= PENDING_CURSOR_MAX_AGE_MS
    pending = null
    const shown = args.tryShow({
      ...current.event,
      press: stillFreshPress,
      awaitsArrival: false
    })
    if (shown || !args.isActive()) {
      disconnectWatchers()
      return
    }
    if (pending === null) {
      pending = current
      syncWatchers()
    }
  }

  // Cover a ref or style write later in this frame. Further retries wait for an actual change.
  const scheduleRetry = (): void => {
    if (pending && retryRaf === null && typeof requestAnimationFrame === 'function') {
      retryRaf = requestAnimationFrame(() => {
        retryRaf = null
        attemptReplay()
      })
    }
  }

  return {
    defer: (event, receivedAt) => {
      const initial = !pending
      pending = { event, receivedAt: receivedAt ?? nowMs() }
      syncWatchers(initial)
    },
    retryNow: () => {
      if (pending) {
        attemptReplay()
        scheduleRetry()
      }
    },
    clear
  }
}
