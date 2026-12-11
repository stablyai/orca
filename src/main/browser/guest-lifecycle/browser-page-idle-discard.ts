import { BrowserGuestPriorityIndex } from '../../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import type {
  BrowserGuestIdleDiscardToken,
  BrowserGuestVisibilityReport
} from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverPolicy
} from '../../../shared/browser/guest-lifecycle/browser-memory-saver'
import { getSystemAwakeClock } from '../../power/awake-clock'
import { onHostMemorySample } from '../../memory/host-memory-sample-tick'
import { readSystemMemoryLevel, type SystemMemoryLevel } from '../../memory/system-memory-pressure'
import { createBrowserPageUrgentDiscard, URGENT_HIDDEN_MS } from './browser-page-urgent-discard'
import {
  isWaitingHiddenEpisode,
  nextIdleDiscardEpisode,
  type IdleDiscardEpisode
} from './browser-page-idle-episode'
import {
  getSystemPowerState,
  subscribeSystemPowerLifecycle
} from '../../power/system-power-lifecycle'

// Keep up to 8 hidden browser guests warm for the full Memory Saver window; trim excess after 5m hidden.
const MAX_LIVE_HIDDEN_BROWSER_GUESTS = 8
const EXCESS_HIDDEN_GUEST_IDLE_MS = 5 * 60_000

/** Clock injection keeps policy tests independent of wall time and shared clock heuristics. */
export function createBrowserPageIdleDiscard(sources: {
  now: () => number
  awake: () => boolean
  subscribe: (changed: () => void) => () => void
  memoryLevel: () => SystemMemoryLevel
  /** The app's periodic memory sample; urgent freeing shares it instead of adding a timer. */
  subscribeMemorySamples: (sample: () => void) => () => void
}) {
  const pages = new Map<string, IdleDiscardEpisode>()
  // Keyed by hiddenAt: one shared idle offset keeps the order, so changing the hours re-keys nothing.
  const deadlines = new BrowserGuestPriorityIndex<IdleDiscardEpisode>()
  const pending = new Map<number, { episode: IdleDiscardEpisode | undefined; retired: boolean }>()
  let policy = readBrowserMemorySaverPolicy(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  const unindex = (pageId: string): void => {
    deadlines.delete(pageId)
    urgent.delete(pageId)
  }
  const index = (pageId: string, episode: IdleDiscardEpisode): void => {
    if (isWaitingHiddenEpisode(episode)) {
      deadlines.set(pageId, episode, episode.hiddenAt)
      if (episode.urgentRefused) {
        urgent.delete(pageId)
      } else {
        urgent.set(pageId, episode, episode.hiddenAt)
      }
    } else {
      unindex(pageId)
    }
  }
  const effectiveIdleMs = (): number =>
    deadlines.size + pending.size > MAX_LIVE_HIDDEN_BROWSER_GUESTS
      ? Math.min(policy.idleMs, EXCESS_HIDDEN_GUEST_IDLE_MS)
      : policy.idleMs
  const schedule = (): void => {
    clearTimeout(timer)
    timer = undefined
    const next = deadlines.peek()
    if (!next || !policy.enabled || !sources.awake() || pending.size >= 4) {
      return
    }
    timer = setTimeout(pump, Math.max(0, next.key + effectiveIdleMs() - sources.now()))
    timer.unref?.()
  }
  const dispatch = (pageId: string, episode: IdleDiscardEpisode, urgent: boolean): void => {
    episode.consumed = true
    episode.urgent = urgent
    episode.attempt += 1
    pending.set(episode.guestId, { episode, retired: false })
    try {
      episode.send({
        browserPageId: pageId,
        webContentsId: episode.guestId,
        generation: episode.generation,
        visible: false,
        policyToken: {
          rendererId: episode.rendererId,
          generation: episode.generation,
          attempt: episode.attempt
        }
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
        if (!next || next.key + effectiveIdleMs() > sources.now()) {
          break
        }
        unindex(next.pageId)
        dispatch(next.pageId, next.entry, false)
      }
    }
    schedule()
  }
  const urgent = createBrowserPageUrgentDiscard<IdleDiscardEpisode>({
    now: sources.now,
    memoryLevel: sources.memoryLevel,
    ready: () => policy.enabled && sources.awake() && pending.size === 0,
    dispatch: (pageId, episode) => {
      deadlines.delete(pageId)
      dispatch(pageId, episode, true)
      schedule()
    }
  })
  const removeRequest = (episode: IdleDiscardEpisode): void => {
    const request = pending.get(episode.guestId)
    if (request?.episode === episode && !request.retired) {
      pending.delete(episode.guestId)
    }
  }
  const matches = (
    pageId: string,
    guestId: number,
    token: BrowserGuestIdleDiscardToken
  ): IdleDiscardEpisode | undefined => {
    const episode = pages.get(pageId)
    return episode &&
      episode.guestId === guestId &&
      episode.rendererId === token.rendererId &&
      episode.generation === token.generation &&
      episode.attempt === token.attempt &&
      pending.get(guestId)?.episode === episode &&
      !pending.get(guestId)?.retired
      ? episode
      : undefined
  }
  const unsubscribe = sources.subscribe(schedule)
  const unsubscribeSamples = sources.subscribeMemorySamples(urgent.sample)
  return {
    report(
      report: BrowserGuestVisibilityReport,
      rendererId: number,
      send: IdleDiscardEpisode['send']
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
      if (previous) {
        removeRequest(previous)
      }
      const episode = nextIdleDiscardEpisode(previous, report, rendererId, sources.now, send)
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
      const now = sources.now()
      const due =
        now >= episode.hiddenAt + effectiveIdleMs() ||
        (episode.urgent &&
          now >= episode.hiddenAt + URGENT_HIDDEN_MS &&
          sources.memoryLevel() === 'critical')
      if (!policy.enabled || !sources.awake() || !due) {
        removeRequest(episode)
        episode.consumed = false
        episode.urgent = false
        if (episode.rearmOnRefusal) {
          episode.urgentRefused = false
          episode.rearmOnRefusal = false
        }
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
        // An urgent refusal's protection may lift, and a hold released in flight already has.
        if (episode.urgent || episode.rearmOnRefusal) {
          episode.urgentRefused = episode.urgent && !episode.rearmOnRefusal
          episode.rearmOnRefusal = false
          episode.consumed = false
          episode.urgent = false
          index(pageId, episode)
        }
        schedule()
      }
    },
    /** A protection that refused this episode's free has lifted; the page waits for its deadline again. */
    rearm(pageId: string): void {
      const episode = pages.get(pageId)
      const request = episode && pending.get(episode.guestId)
      if (!(episode?.consumed || episode?.urgentRefused) || request?.retired) {
        return
      }
      if (request?.episode === episode) {
        // Its refusal re-arms the page once the in-flight request settles.
        episode.rearmOnRefusal = true
        return
      }
      Object.assign(episode, {
        rearmOnRefusal: false,
        consumed: false,
        urgent: false,
        urgentRefused: false
      })
      index(pageId, episode)
      schedule()
    },
    retired(pageId: string, guestId: number): void {
      const episode = pages.get(pageId)
      if (episode) {
        unindex(pageId)
        episode.consumed = true
        episode.rearmOnRefusal = false
      }
      pending.set(guestId, { episode, retired: true })
      schedule()
    },
    destroyed(pageId: string, guestId: number): void {
      pending.delete(guestId)
      const episode = pages.get(pageId)
      if (episode?.guestId === guestId) {
        episode.visibilityKnown = false
        unindex(pageId)
      }
      schedule()
    },
    close(pageId: string): void {
      const episode = pages.get(pageId)
      if (episode) {
        removeRequest(episode)
      }
      pages.delete(pageId)
      unindex(pageId)
      schedule()
    },
    /** Pages Memory Saver would free: hidden this long on its own awake clock, and passing the
     *  same protection check its discard admission runs. */
    countHiddenLoadedPages(hiddenForMs: number, canFree: (pageId: string) => boolean): number {
      const cutoff = sources.now() - hiddenForMs
      let count = 0
      for (const [pageId, episode] of pages) {
        if (isWaitingHiddenEpisode(episode) && episode.hiddenAt <= cutoff && canFree(pageId)) {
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
      unsubscribeSamples()
      clearTimeout(timer)
      urgent.dispose()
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
    memoryLevel: () => readSystemMemoryLevel(),
    subscribeMemorySamples: onHostMemorySample
  }))
}
