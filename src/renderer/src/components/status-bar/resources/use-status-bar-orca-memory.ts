import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import {
  STATUS_BAR_MEMORY_FUTURE_SKEW_MS,
  STATUS_BAR_MEMORY_MAX_AGE_MS
} from '../../../../../shared/diagnostics/status-bar-memory-settings'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

// Why: focus flapping and repeated hovers inside this gap send no IPC; main answers from its cache anyway.
export const STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS = 15_000
/** While this window is active, a reading this old is refreshed (main's floor still applies: 60 s, 5 min on Windows). */
export const STATUS_BAR_ORCA_MEMORY_REFRESH_DUE_MS = 2 * 60_000
/** After a due refresh that brought no newer reading (skipped, failed, or answered from cache), wait this long. */
export const STATUS_BAR_ORCA_MEMORY_DUE_RETRY_MS = 60_000

/** `sampledAt` is when the oldest reading behind `bytes` was taken; `complete` that every Orca process had a real one. */
export type OrcaMemorySample = { bytes: number; sampledAt: number; complete: boolean }

/**
 * Shown only between 0 and 10 minutes old by the wall clock now. A sample from the future beyond the
 * skew (the clock went back) has no knowable age, so it is treated as expired and refreshed.
 */
function isUnexpired(sampledAt: number, now: number): boolean {
  const age = now - sampledAt
  return age >= -STATUS_BAR_MEMORY_FUTURE_SKEW_MS && age <= STATUS_BAR_MEMORY_MAX_AGE_MS
}

function isValidSample(sample: OrcaMemorySample | null): sample is OrcaMemorySample {
  return (
    sample !== null &&
    sample.complete &&
    Number.isFinite(sample.bytes) &&
    sample.bytes > 0 &&
    Number.isFinite(sample.sampledAt)
  )
}

/**
 * The status bar's Orca figure is a view of the snapshot the Resources panel shows; it has no
 * collector. While this window is active it asks for the panel's sweep on focus, when its tooltip
 * opens, and once the shown reading is 2 minutes old; main answers from a recent snapshot or runs one
 * sweep. Every request passes one gate, so at most one goes out per occasion. A sample that is
 * incomplete, not above 0, or older than 10 minutes shows nothing, in any window.
 */
export function useStatusBarOrcaMemory({
  enabled,
  sample,
  onSnapshot
}: {
  enabled: boolean
  /** The shown snapshot's Orca figure and collection time; the panel's Orca row renders the same. */
  sample: OrcaMemorySample | null
  /** Stores an answer if it is newer than the shown snapshot. */
  onSnapshot: (snapshot: MemorySnapshot) => void
}): { label: string | null; onLookedAt: () => void } {
  const active = useWindowActive(enabled)
  // The reading time of a sample that aged out with no newer one to replace it.
  const [agedOut, setAgedOut] = useState<number | null>(null)
  // The newest complete sample seen, so a later partial sweep doesn't blank a valid figure.
  const [lastComplete, setLastComplete] = useState<OrcaMemorySample | null>(null)
  // Monotonic time of the last request of any kind (focus, hover or due).
  const lastRequestAt = useRef(-Infinity)
  // Re-arms the timer right after a due refresh fires (not when it settles, so a refresh that never
  // answers can't hold off the 10-minute hide).
  const [dueTick, setDueTick] = useState(0)
  // Answers that arrive after the figure is turned off are dropped.
  const enabledRef = useRef(enabled)

  const valid = enabled && isValidSample(sample) ? sample : null
  // Why render-time: an effect would paint a stale or disabled value for a frame.
  if (!enabled && lastComplete !== null) {
    setLastComplete(null)
  } else if (
    valid &&
    (lastComplete === null ||
      valid.sampledAt > lastComplete.sampledAt ||
      // The kept one aged out or was stamped in the future (clock went back): a lower stamp replaces it.
      (lastComplete.sampledAt === agedOut && valid.sampledAt !== agedOut))
  ) {
    setLastComplete(valid)
  }
  // The freshest source reading wins, whichever sweep carried it.
  // A reading marked aged out (expired, or stamped in the future) never shadows another one.
  const candidate = enabled && lastComplete?.sampledAt !== agedOut ? lastComplete : null
  const usable = valid?.sampledAt !== agedOut ? valid : null
  const shown =
    usable && (candidate === null || usable.sampledAt >= candidate.sampledAt) ? usable : candidate
  const sampledAt = shown?.sampledAt ?? null
  const label =
    shown !== null && agedOut !== shown.sampledAt ? formatMemoryCompact(shown.bytes) : null

  // Why layout effect: it runs before paint, so an already expired reading is never painted. It also
  // runs when a new sample arrives, so a kept reading the clock now puts in the future gives way to it.
  const incomingSampledAt = valid?.sampledAt ?? null
  useLayoutEffect(() => {
    if (sampledAt !== null && !isUnexpired(sampledAt, Date.now())) {
      setAgedOut(sampledAt)
    }
  }, [sampledAt, incomingSampledAt])

  useEffect(() => {
    enabledRef.current = enabled
  }, [enabled])

  // The one gate every request passes. Monotonic: a wall clock that went back must not hold retries off.
  const refresh = useCallback((): Promise<void> => {
    const now = performance.now()
    if (now - lastRequestAt.current < STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS) {
      return Promise.resolve()
    }
    lastRequestAt.current = now
    return window.api.memory.getSnapshot({ statusBarRefresh: true }).then(
      (snapshot) => {
        if (enabledRef.current) {
          onSnapshot(snapshot)
        }
      },
      // Skips and failures are the status bar's alone; the panel's error state is untouched.
      () => {}
    )
  }, [onSnapshot])

  // The one due rule, read both when the timer arms and when it fires: a refresh is due once the reading
  // is 2 minutes old and no request of any kind went out in the last STATUS_BAR_ORCA_MEMORY_DUE_RETRY_MS.
  const msUntilDue = useCallback(
    (sampledAt: number): number =>
      Math.max(
        sampledAt + STATUS_BAR_ORCA_MEMORY_REFRESH_DUE_MS - Date.now(),
        lastRequestAt.current + STATUS_BAR_ORCA_MEMORY_DUE_RETRY_MS - performance.now(),
        0
      ),
    []
  )

  // Declared before the timer effect, so on focus its request is recorded before the timer arms.
  useEffect(() => {
    if (active) {
      void refresh()
    }
  }, [active, refresh])

  // One timer for the earlier of two deadlines. Hide at 10 minutes, in any window, whether or not any
  // reply came. In an active window only, refresh once the reading is 2 minutes old and no request of
  // any kind went out in the last STATUS_BAR_ORCA_MEMORY_DUE_RETRY_MS, so a refocus or overdue wake
  // sends one request, and nothing newer means at most one per minute per window.
  useEffect(() => {
    if (sampledAt === null) {
      return
    }
    const now = Date.now()
    if (!isUnexpired(sampledAt, now)) {
      // Expired, or stamped in the future (the clock went back): hide now and, if active, refresh
      // (through the gate, so a focus request made just now isn't repeated).
      const timer = setTimeout(() => {
        setAgedOut(sampledAt)
        if (active) {
          void refresh()
        }
      }, 0)
      return () => clearTimeout(timer)
    }
    // Capped at the age bound, so a clock that went back can't stretch it.
    const hideIn = Math.min(
      STATUS_BAR_MEMORY_MAX_AGE_MS,
      sampledAt + STATUS_BAR_MEMORY_MAX_AGE_MS - now
    )
    const dueIn = active ? msUntilDue(sampledAt) : Number.POSITIVE_INFINITY
    if (hideIn <= dueIn) {
      const timer = setTimeout(
        () => {
          setAgedOut(sampledAt)
          if (active) {
            void refresh()
          }
        },
        Math.max(0, hideIn)
      )
      return () => clearTimeout(timer)
    }
    const timer = setTimeout(() => {
      // A hover or focus request since arming moved the deadline: re-arm without sending. The hide
      // deadline is recomputed on re-arm, so this never delays it.
      if (msUntilDue(sampledAt) === 0) {
        void refresh()
      }
      setDueTick((tick) => tick + 1)
    }, dueIn)
    return () => clearTimeout(timer)
  }, [sampledAt, active, refresh, dueTick, msUntilDue])

  // Why gated here: a hover on an inactive window must start nothing, not even IPC.
  const onLookedAt = useCallback((): void => {
    if (active) {
      void refresh()
    }
  }, [active, refresh])

  return { label, onLookedAt }
}
