import { BrowserGuestPriorityIndex } from '../../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import type {
  BrowserGuestIdleDiscardRequest,
  BrowserGuestIdleDiscardToken,
  BrowserGuestVisibilityReport
} from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverPolicy
} from '../../../shared/browser/guest-lifecycle/browser-memory-saver'
import { getSystemAwakeClock } from '../../power/awake-clock'
import { isSystemMemoryCritical } from '../../memory/system-memory-pressure'
import {
  getSystemPowerState,
  subscribeSystemPowerLifecycle
} from '../../power/system-power-lifecycle'

type Episode = {
  rendererId: number
  guestId: number
  generation: number
  visible: boolean | null
  visibilityKnown: boolean
  revisits: number
  /** Awake-clock time the page went hidden; the deadline follows the live Memory Saver hours. */
  hiddenAt: number | null
  consumed: boolean
  /** Sent because system memory ran critically low, before its Memory Saver hours were up. */
  urgent: boolean
  send: (request: BrowserGuestIdleDiscardRequest) => void
}

// Chromium's urgent discarding: under critical memory pressure, free the least recently seen
// page hidden at least 10 minutes, one at a time, re-checking every 5 seconds.
const URGENT_HIDDEN_MS = 10 * 60_000
const URGENT_POLL_MS = 5_000

/** Clock injection keeps policy tests independent of wall time and shared clock heuristics. */
export function createBrowserPageIdleDiscard(sources: {
  now: () => number
  awake: () => boolean
  subscribe: (changed: () => void) => () => void
  memoryCritical: () => boolean
}) {
  const pages = new Map<string, Episode>()
  // Keyed by hiddenAt: one shared idle offset keeps the order, so changing the hours re-keys nothing.
  const deadlines = new BrowserGuestPriorityIndex<Episode>()
  const pending = new Map<number, { episode: Episode | undefined; retired: boolean }>()
  let policy = readBrowserMemorySaverPolicy(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let urgentTimer: ReturnType<typeof setTimeout> | undefined
  const index = (pageId: string, episode: Episode): void => {
    if (
      episode.visibilityKnown &&
      episode.visible === false &&
      episode.revisits <= 15 &&
      !episode.consumed &&
      episode.hiddenAt !== null
    ) {
      deadlines.set(pageId, episode, episode.hiddenAt)
    } else {
      deadlines.delete(pageId)
    }
  }
  const schedule = (): void => {
    clearTimeout(timer)
    timer = undefined
    clearTimeout(urgentTimer)
    urgentTimer = undefined
    const next = deadlines.peek()
    if (!next || !policy.enabled || !sources.awake()) {
      return
    }
    const now = sources.now()
    if (pending.size === 0) {
      // Waits until the oldest hidden page could be freed urgently, so pages seen recently cost no polling.
      urgentTimer = setTimeout(
        urgentPump,
        Math.max(URGENT_POLL_MS, next.key + URGENT_HIDDEN_MS - now)
      )
      urgentTimer.unref?.()
    }
    if (pending.size < 4) {
      timer = setTimeout(pump, Math.max(0, next.key + policy.idleMs - now))
      timer.unref?.()
    }
  }
  const dispatch = (pageId: string, episode: Episode, urgent: boolean): void => {
    episode.consumed = true
    episode.urgent = urgent
    pending.set(episode.guestId, { episode, retired: false })
    try {
      episode.send({
        browserPageId: pageId,
        webContentsId: episode.guestId,
        generation: episode.generation,
        visible: false,
        policyToken: { rendererId: episode.rendererId, generation: episode.generation }
      })
    } catch {
      pending.delete(episode.guestId)
    }
  }
  const pump = (): void => {
    timer = undefined
    if (policy.enabled && sources.awake()) {
      // Acknowledgments schedule another bounded batch, never a whole-inventory sweep.
      for (let count = 0; count < 4 && pending.size < 4; count++) {
        const next = deadlines.peek()
        if (!next || next.key + policy.idleMs > sources.now()) {
          break
        }
        deadlines.pop()
        dispatch(next.pageId, next.entry, false)
      }
    }
    schedule()
  }
  const urgentPump = (): void => {
    urgentTimer = undefined
    const next = deadlines.peek()
    if (
      next &&
      pending.size === 0 &&
      policy.enabled &&
      sources.awake() &&
      next.key + URGENT_HIDDEN_MS <= sources.now() &&
      sources.memoryCritical()
    ) {
      deadlines.pop()
      dispatch(next.pageId, next.entry, true)
    }
    schedule()
  }
  const removeRequest = (episode: Episode): void => {
    const request = pending.get(episode.guestId)
    if (request?.episode === episode && !request.retired) {
      pending.delete(episode.guestId)
    }
  }
  const matches = (
    pageId: string,
    guestId: number,
    token: BrowserGuestIdleDiscardToken
  ): Episode | undefined => {
    const episode = pages.get(pageId)
    return episode &&
      episode.guestId === guestId &&
      episode.rendererId === token.rendererId &&
      episode.generation === token.generation &&
      pending.get(guestId)?.episode === episode &&
      !pending.get(guestId)?.retired
      ? episode
      : undefined
  }
  const unsubscribe = sources.subscribe(schedule)
  return {
    report(
      report: BrowserGuestVisibilityReport,
      rendererId: number,
      send: Episode['send']
    ): boolean {
      const previous = pages.get(report.browserPageId)
      if (
        previous &&
        previous.rendererId === rendererId &&
        previous.guestId === report.webContentsId &&
        report.generation < previous.generation
      ) {
        return false
      }
      if (
        previous?.rendererId === rendererId &&
        previous.guestId === report.webContentsId &&
        previous.generation === report.generation &&
        previous.visible === report.visible
      ) {
        return false
      }
      const visible = report.visible ?? previous?.visible ?? null
      const sameVisibility = previous?.visible === visible
      if (previous) {
        removeRequest(previous)
      }
      const episode: Episode = {
        rendererId,
        guestId: report.webContentsId,
        generation: report.generation,
        visible,
        visibilityKnown: report.visible !== null,
        revisits:
          (previous?.revisits ?? 0) +
          (previous && previous.visible === false && visible === true ? 1 : 0),
        hiddenAt: sameVisibility
          ? (previous?.hiddenAt ?? null)
          : visible === false
            ? sources.now()
            : null,
        consumed: sameVisibility && previous?.consumed === true,
        urgent: false,
        send
      }
      pages.set(report.browserPageId, episode)
      index(report.browserPageId, episode)
      schedule()
      return true
    },
    admit(pageId: string, guestId: number, token: BrowserGuestIdleDiscardToken): boolean {
      const episode = matches(pageId, guestId, token)
      if (
        !episode ||
        !episode.visibilityKnown ||
        episode.visible !== false ||
        episode.revisits > 15 ||
        episode.hiddenAt === null
      ) {
        return false
      }
      const waitMs = episode.urgent ? URGENT_HIDDEN_MS : policy.idleMs
      if (!policy.enabled || !sources.awake() || sources.now() < episode.hiddenAt + waitMs) {
        removeRequest(episode)
        episode.consumed = false
        episode.urgent = false
        index(pageId, episode)
        schedule()
        return false
      }
      return true
    },
    refuse(pageId: string, guestId: number, token: BrowserGuestIdleDiscardToken): void {
      const episode = matches(pageId, guestId, token)
      if (episode) {
        removeRequest(episode)
        schedule()
      }
    },
    retired(pageId: string, guestId: number): void {
      const episode = pages.get(pageId)
      if (episode) {
        deadlines.delete(pageId)
        episode.consumed = true
      }
      pending.set(guestId, { episode, retired: true })
      schedule()
    },
    destroyed(pageId: string, guestId: number): void {
      pending.delete(guestId)
      const episode = pages.get(pageId)
      if (episode?.guestId === guestId) {
        episode.visibilityKnown = false
        deadlines.delete(pageId)
      }
      schedule()
    },
    close(pageId: string): void {
      const episode = pages.get(pageId)
      if (episode) {
        removeRequest(episode)
      }
      pages.delete(pageId)
      deadlines.delete(pageId)
      schedule()
    },
    /** Pages Memory Saver would free: hidden this long on its own awake clock, and passing the
     *  same protection check its discard admission runs. */
    countHiddenLoadedPages(hiddenForMs: number, canFree: (pageId: string) => boolean): number {
      const cutoff = sources.now() - hiddenForMs
      let count = 0
      for (const [pageId, episode] of pages) {
        if (
          episode.visibilityKnown &&
          episode.visible === false &&
          episode.revisits <= 15 &&
          !episode.consumed &&
          episode.hiddenAt !== null &&
          episode.hiddenAt <= cutoff &&
          canFree(pageId)
        ) {
          count += 1
        }
      }
      return count
    },
    /** Live setting changes move every waiting deadline at once; already freed pages stay freed. */
    configure(next: BrowserMemorySaverPolicy): void {
      policy = next
      schedule()
    },
    dispose(): void {
      unsubscribe()
      clearTimeout(timer)
      clearTimeout(urgentTimer)
      pages.clear()
      deadlines.clear()
      pending.clear()
    }
  }
}

let scheduler: ReturnType<typeof createBrowserPageIdleDiscard> | undefined
export function getBrowserPageIdleDiscard(): ReturnType<typeof createBrowserPageIdleDiscard> {
  return (scheduler ??= createBrowserPageIdleDiscard({
    now: () => getSystemAwakeClock().now(),
    awake: () => getSystemPowerState() === 'awake',
    subscribe: (changed) => {
      getSystemAwakeClock()
      return subscribeSystemPowerLifecycle({ onSuspend: changed, onResume: changed })
    },
    memoryCritical: () => isSystemMemoryCritical()
  }))
}
