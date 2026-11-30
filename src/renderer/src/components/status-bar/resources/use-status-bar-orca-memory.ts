import { useCallback, useEffect, useRef, useState } from 'react'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { ORCA_APP_MEMORY_MAX_AGE_MS } from '../../../../../shared/diagnostics/orca-app-memory-reading'
import { formatMemoryCompact } from './popover/resource-usage-metrics'

/** Main reuses its sample for 2 minutes, so a faster timer would only add wakeups. */
export const STATUS_BAR_ORCA_MEMORY_POLL_MS = 120_000
// Why: focus flapping and repeated hovers inside this gap send no IPC.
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
 * The status bar's Orca figure. While the Resources view is visible it is the sample that view
 * shows, so the two cannot differ. Otherwise it is main's last sample, asked for on focus, on hover
 * and every 2 minutes while this window is active, and hidden once older than the age bound. The
 * label, and with it the segment, renders again only when the rounded text changes.
 */
export function useStatusBarOrcaMemory({
  enabled,
  panelOpen,
  panelSample
}: {
  enabled: boolean
  /** The Resources view is visible (popover open on its Resources tab, window shown). */
  panelOpen: boolean
  /** The sample the Resources view shows: its snapshot's Orca figure and collection time. */
  panelSample: OrcaMemorySample | null
}): { label: string | null; onLookedAt: () => void } {
  const active = useWindowActive(enabled)
  const [label, setLabel] = useState<string | null>(null)
  const sampling = useRef<{
    lastRequestAt: number
    // Bumped on disable and when the view opens, so an answer from before can't repaint.
    generation: number
    label: string | null
    collectedAt: number
    expiry: ReturnType<typeof setTimeout> | null
  }>({
    lastRequestAt: -Infinity,
    generation: 0,
    label,
    collectedAt: -Infinity,
    expiry: null
  })

  const panelLabel =
    enabled && panelOpen && isValidSample(panelSample)
      ? formatMemoryCompact(panelSample.bytes)
      : null
  const panelCollectedAt = panelLabel === null ? null : (panelSample?.collectedAt ?? null)
  // Why render-time: an effect would paint a stale or disabled value for a frame.
  if (!enabled && label !== null) {
    setLabel(null)
  } else if (panelLabel !== null && panelLabel !== label) {
    setLabel(panelLabel)
  }

  const clearExpiry = useCallback((): void => {
    const current = sampling.current
    if (current.expiry !== null) {
      clearTimeout(current.expiry)
      current.expiry = null
    }
  }, [])

  // Hide a carried sample once it passes the age bound; one timer, replaced by each newer sample.
  const scheduleExpiry = useCallback((): void => {
    const current = sampling.current
    clearExpiry()
    const remaining = current.collectedAt + ORCA_APP_MEMORY_MAX_AGE_MS - Date.now()
    if (current.label === null) {
      return
    }
    if (remaining <= 0) {
      current.label = null
      setLabel(null)
      return
    }
    current.expiry = setTimeout(() => {
      current.expiry = null
      current.label = null
      setLabel(null)
    }, remaining)
  }, [clearExpiry])

  useEffect(() => {
    const current = sampling.current
    current.label = label
  }, [label])

  // The view's sample is the accepted one; carry it with its own collection time past closing.
  useEffect(() => {
    if (panelLabel === null || panelCollectedAt === null) {
      return
    }
    const current = sampling.current
    current.label = panelLabel
    current.collectedAt = panelCollectedAt
    clearExpiry()
  }, [panelLabel, panelCollectedAt, clearExpiry])

  useEffect(() => {
    const current = sampling.current
    if (panelOpen) {
      current.generation++
      return
    }
    if (enabled) {
      scheduleExpiry()
    }
  }, [panelOpen, enabled, scheduleExpiry])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const current = sampling.current
    return () => {
      current.generation++
      current.lastRequestAt = -Infinity
      current.collectedAt = -Infinity
      clearExpiry()
    }
  }, [enabled, clearExpiry])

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
      .then((reading) => {
        if (current.generation !== generation) {
          return
        }
        if (reading.state === 'unavailable') {
          if (current.label !== null) {
            current.label = null
            current.collectedAt = -Infinity
            clearExpiry()
            setLabel(null)
          }
          return
        }
        const sample = { bytes: reading.bytes, collectedAt: reading.collectedAt }
        // An older sample than the one shown (say, the view's last) never replaces it.
        if (!isValidSample(sample) || sample.collectedAt < current.collectedAt) {
          return
        }
        const next = formatMemoryCompact(sample.bytes)
        current.collectedAt = sample.collectedAt
        if (next !== current.label) {
          current.label = next
          setLabel(next)
        }
        scheduleExpiry()
      })
      .catch(() => {})
  }, [clearExpiry, scheduleExpiry])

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

  // Why gated here: a hover on an inactive window must start nothing, not even IPC.
  const onLookedAt = useCallback((): void => {
    if (reading) {
      request()
    }
  }, [reading, request])

  return { label: panelLabel ?? label, onLookedAt }
}
