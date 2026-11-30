import { useCallback, useEffect, useRef, useState } from 'react'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

/** Main reuses its last value for 2 minutes, so a faster timer would only add wakeups. */
export const STATUS_BAR_ORCA_MEMORY_POLL_MS = 120_000
// Why: focus flapping and repeated hovers inside this gap reuse the label without IPC.
export const STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS = 15_000

function usableBytes(bytes: number | null | undefined): bytes is number {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
}

/**
 * The status bar's Orca figure. While Resources is open it is the panel's own Orca value, so the
 * two cannot differ. While it is closed, main is asked on focus, on hover, and every 2 minutes,
 * only while this window is active. The label changes, and the segment renders, only when the
 * rounded text does.
 */
export function useStatusBarOrcaMemory({
  enabled,
  panelOpen,
  panelMemory
}: {
  enabled: boolean
  panelOpen: boolean
  /** The panel's Orca figure from the snapshot it is showing; null before its first sample. */
  panelMemory: number | null
}): { label: string | null; onLookedAt: () => void } {
  const active = useWindowActive(enabled)
  const [label, setLabel] = useState<string | null>(null)
  // generation is bumped on disable so an answer from before can't repaint.
  const sampling = useRef({ lastRequestAt: -Infinity, generation: 0, label })

  const panelLabel =
    enabled && panelOpen && usableBytes(panelMemory) ? formatMemoryCompact(panelMemory) : null
  // Why render-time: an effect would paint a stale or disabled value for a frame.
  if (!enabled && label !== null) {
    setLabel(null)
  } else if (panelLabel !== null && panelLabel !== label) {
    setLabel(panelLabel)
  }
  useEffect(() => {
    sampling.current.label = label
  }, [label])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const current = sampling.current
    return () => {
      current.generation++
      current.lastRequestAt = -Infinity
    }
  }, [enabled])

  const request = useCallback((): void => {
    const current = sampling.current
    const now = Date.now()
    if (now - current.lastRequestAt < STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS) {
      return
    }
    current.lastRequestAt = now
    const generation = current.generation
    void window.api.memory
      .getOrcaAppMemory()
      .then((bytes) => {
        if (current.generation !== generation || !usableBytes(bytes)) {
          return
        }
        const next = formatMemoryCompact(bytes)
        if (next !== current.label) {
          current.label = next
          setLabel(next)
        }
      })
      .catch(() => {})
  }, [])

  const reading = active && !panelOpen
  useEffect(() => {
    if (!reading) {
      return
    }
    return installWindowVisibilityInterval({
      run: request,
      intervalMs: STATUS_BAR_ORCA_MEMORY_POLL_MS
    })
  }, [reading, request])

  const onLookedAt = useCallback((): void => {
    if (reading) {
      request()
    }
  }, [reading, request])

  return { label: panelLabel ?? label, onLookedAt }
}
