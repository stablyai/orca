import { useCallback, useEffect, useRef, useState } from 'react'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { STATUS_BAR_MEMORY_MAX_AGE_MS } from '../../../../../shared/diagnostics/status-bar-memory-settings'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

// Why: focus flapping and repeated hovers inside this gap send no IPC; main answers from its cache anyway.
export const STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS = 15_000

export type OrcaMemorySample = { bytes: number; collectedAt: number }

function isValidSample(sample: OrcaMemorySample | null): sample is OrcaMemorySample {
  return (
    sample !== null &&
    Number.isFinite(sample.bytes) &&
    sample.bytes > 0 &&
    Number.isFinite(sample.collectedAt)
  )
}

/**
 * The status bar's Orca figure is a view of the snapshot the Resources panel shows; it has no
 * collector. It asks for the panel's sweep when this window gains focus, when its tooltip opens, and
 * when the shown sample ages out while the window is active; main answers from a recent snapshot or
 * runs one sweep. A sample older than the age bound, or not above 0, shows nothing.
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
  // The collection time of a sample that aged out with no newer one to replace it.
  const [agedOut, setAgedOut] = useState<number | null>(null)
  const lastRequestAt = useRef(-Infinity)

  const shown = enabled && isValidSample(sample) ? sample : null
  const collectedAt = shown?.collectedAt ?? null
  const label =
    shown !== null && agedOut !== shown.collectedAt ? formatMemoryCompact(shown.bytes) : null

  const refresh = useCallback(
    (force: boolean): Promise<void> => {
      const now = Date.now()
      if (!force && now - lastRequestAt.current < STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS) {
        return Promise.resolve()
      }
      lastRequestAt.current = now
      return window.api.memory.getSnapshot({ statusBarRefresh: true }).then(onSnapshot, () => {})
    },
    [onSnapshot]
  )

  useEffect(() => {
    if (active) {
      void refresh(false)
    }
  }, [active, refresh])

  // Age-out: an active window asks for a newer sample first; an inactive one just hides the figure.
  useEffect(() => {
    if (collectedAt === null) {
      return
    }
    let disposed = false
    const remaining = collectedAt + STATUS_BAR_MEMORY_MAX_AGE_MS - Date.now()
    const timer = setTimeout(
      () => {
        const settle = active ? refresh(true) : Promise.resolve()
        void settle.then(() => {
          if (!disposed) {
            setAgedOut(collectedAt)
          }
        })
      },
      Math.max(0, remaining)
    )
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [collectedAt, active, refresh])

  // Why gated here: a hover on an inactive window must start nothing, not even IPC.
  const onLookedAt = useCallback((): void => {
    if (active) {
      void refresh(false)
    }
  }, [active, refresh])

  return { label, onLookedAt }
}
