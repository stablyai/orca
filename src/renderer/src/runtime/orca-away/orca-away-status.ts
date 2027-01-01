import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import {
  CALM_STATUS_HEALTHY_HOLD_MS,
  CALM_STATUS_IDLE,
  stepCalmStatusReveal
} from '#shared/remote-runtime/connection-status/calm-status-reveal'
import type { OrcaAwayApi } from '../../../../preload/api/window-ui/orca-away-api'

const SCHEDULE = {
  revealDelayMs: 2_000,
  minVisibleMs: 2_000,
  healthyHoldMs: CALM_STATUS_HEALTHY_HOLD_MS
}

type OrcaAwayStatus = {
  /** True from the loss itself, before anything shows: what a chat sends now would be lost. */
  away: boolean
  /** The start of the gap the window is reporting; null while it reports none. */
  shownGap: number | null
  /** Shows a running gap without its silent start: somebody just tried to send. */
  showNow: () => void
}
const HERE: OrcaAwayStatus = { away: false, shownGap: null, showNow: () => {} }

/** One clock per window, so every chat and terminal shows and hides the notice together. */
export function createOrcaAwayStatus(api: Pick<OrcaAwayApi, 'readSince' | 'onSinceChanged'>) {
  const store = createStore(() => ({ ...HERE, showNow: () => step(true) }))
  let since: number | null | undefined
  let reveal = CALM_STATUS_IDLE
  let timer: ReturnType<typeof setTimeout> | undefined
  const step = (immediate = false): void => {
    clearTimeout(timer)
    const down = typeof since === 'number'
    const { next, visible, recheckInMs } = stepCalmStatusReveal(
      reveal,
      { down, immediate, now: Date.now(), since },
      SCHEDULE
    )
    reveal = next
    if (recheckInMs !== null) {
      timer = setTimeout(step, recheckInMs)
    }
    store.setState({ away: down || visible, shownGap: visible ? next.downSince : null })
  }
  const update = (next: number | null): void => {
    since = next
    step()
  }
  api.onSinceChanged(update)
  void api
    .readSince()
    .then((read) => since === undefined && update(read))
    .catch(() => undefined)
  return store
}

const api = globalThis.window?.api?.orcaAway
const status = api ? createOrcaAwayStatus(api) : createStore(() => HERE)

export const useOrcaAwayGap = (): number | null => useStore(status, (state) => state.shownGap)
/** Somebody tried to send: shows a running gap at once. True when the attempt must wait for Orca. */
export function showOrcaAwayNow(): boolean {
  const { away, showNow } = status.getState()
  if (away) {
    showNow()
  }
  return status.getState().away
}
export const useOrcaAway = (): boolean => useStore(status, (state) => state.away)

/** True once Orca is back from a gap; false if none is reported, so something else failed. */
export function waitForOrca(): Promise<boolean> {
  return new Promise((resolve) => {
    let wasAway = false
    const finish = (returned: boolean): void => {
      clearTimeout(unreported)
      stop()
      resolve(returned)
    }
    // A call can fail a moment before the main process reports the loss.
    const unreported = setTimeout(() => finish(false), 5_000)
    const look = ({ away }: OrcaAwayStatus): void => {
      if (away) {
        wasAway = true
        clearTimeout(unreported)
      } else if (wasAway) {
        finish(true)
      }
    }
    const stop = status.subscribe(look)
    look(status.getState())
  })
}

/** A deadline that counts only while Orca is here, because the call it limits waits out a gap. */
export function startDeadlineWhileOrcaIsHere(act: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let wasAway: boolean | undefined
  const follow = ({ away }: OrcaAwayStatus): void => {
    if (away !== wasAway) {
      wasAway = away
      clearTimeout(timer)
      timer = away ? undefined : setTimeout(act, ms)
    }
  }
  const stop = status.subscribe(follow)
  follow(status.getState())
  return () => {
    stop()
    clearTimeout(timer)
  }
}

/** Acts at once, or when a running gap ends, at most as late as the main process holds a call. */
export function whenOrcaIsHere(act: () => void): () => void {
  if (!status.getState().away) {
    act()
    return () => {}
  }
  const cancel = (): void => {
    clearTimeout(timer)
    stop()
  }
  const finish = (): void => {
    cancel()
    act()
  }
  const timer = setTimeout(finish, 20_000)
  const stop = status.subscribe(({ away }) => !away && finish())
  return cancel
}

export function retryOrcaNow(): void {
  void api?.retry().catch(() => undefined)
}
