import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { STATUS_BAR_MEMORY_MAX_AGE_MS } from '../../../../../shared/diagnostics/status-bar-memory-settings'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

// Why: focus flapping and repeated hovers inside this gap send no IPC; main answers from its cache anyway.
export const STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS = 15_000

/** `sampledAt` is when the oldest reading behind `bytes` was taken; `complete` that every Orca process had a real one. */
export type OrcaMemorySample = { bytes: number; sampledAt: number; complete: boolean }

/** A sample stamped further ahead than this is taken as a clock rollback, so its age is unknown. */
export const STATUS_BAR_MEMORY_FUTURE_SKEW_MS = 5_000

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
 * collector. It asks for the panel's sweep when this window gains focus, when its tooltip opens, and
 * when the shown sample ages out while the window is active; main answers from a recent snapshot or
 * runs one sweep. A sample that is incomplete, not above 0, or older than the age bound shows nothing.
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
  const lastRequestAt = useRef(-Infinity)
  // Answers that arrive after the figure is turned off are dropped.
  const enabledRef = useRef(enabled)

  const valid = enabled && isValidSample(sample) ? sample : null
  // Why render-time: an effect would paint a stale or disabled value for a frame.
  if (!enabled && lastComplete !== null) {
    setLastComplete(null)
  } else if (valid && (lastComplete === null || valid.sampledAt > lastComplete.sampledAt)) {
    setLastComplete(valid)
  }
  // The freshest source reading wins, whichever sweep carried it.
  const candidate = enabled ? lastComplete : null
  const shown =
    valid && (candidate === null || valid.sampledAt >= candidate.sampledAt) ? valid : candidate
  const sampledAt = shown?.sampledAt ?? null
  const label =
    shown !== null && agedOut !== shown.sampledAt ? formatMemoryCompact(shown.bytes) : null

  // Why layout effect: it runs before paint, so an already expired reading is never painted.
  useLayoutEffect(() => {
    if (sampledAt !== null && !isUnexpired(sampledAt, Date.now())) {
      setAgedOut(sampledAt)
    }
  }, [sampledAt])

  useEffect(() => {
    enabledRef.current = enabled
  }, [enabled])

  const refresh = useCallback(
    (force: boolean): Promise<void> => {
      const now = Date.now()
      if (!force && now - lastRequestAt.current < STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS) {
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
    },
    [onSnapshot]
  )

  useEffect(() => {
    if (active) {
      void refresh(false)
    }
  }, [active, refresh])

  // Age-out hides the figure at once; an active window also asks for a newer sample.
  useEffect(() => {
    if (sampledAt === null) {
      return
    }
    // Capped at the age bound, so a clock that went back can't stretch it; a future stamp fires at once.
    const now = Date.now()
    const delay = isUnexpired(sampledAt, now)
      ? Math.min(STATUS_BAR_MEMORY_MAX_AGE_MS, sampledAt + STATUS_BAR_MEMORY_MAX_AGE_MS - now)
      : 0
    const timer = setTimeout(
      () => {
        setAgedOut(sampledAt)
        if (active) {
          void refresh(true)
        }
      },
      Math.max(0, delay)
    )
    return () => clearTimeout(timer)
  }, [sampledAt, active, refresh])

  // Why gated here: a hover on an inactive window must start nothing, not even IPC.
  const onLookedAt = useCallback((): void => {
    if (active) {
      void refresh(false)
    }
  }, [active, refresh])

  return { label, onLookedAt }
}
