import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { GeminiUsageSnapshot } from '../../../../shared/agent-usage/analytics/gemini-usage-types'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'

const REFRESH_MS = 60_000

export function useGeminiUsage(enabled = true) {
  const [snapshot, setSnapshot] = useState<GeminiUsageSnapshot | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const active = useRef(false)

  async function refresh(): Promise<void> {
    const getUsage = window.api.stats?.getGeminiUsage
    if (!enabled || !getUsage || pending.current) {
      return
    }
    pending.current = true
    setBusy(true)
    try {
      const next = await getUsage()
      if (active.current) {
        if (next) {
          setSnapshot(next)
        }
        setError(!next)
      }
    } catch {
      if (active.current) {
        setError(true)
      }
    }
    pending.current = false
    if (active.current) {
      setBusy(false)
    }
  }

  const poll = useEffectEvent(() => void refresh())
  useEffect(() => {
    if (!enabled) {
      return
    }
    active.current = true
    if (!isWindowVisible()) {
      poll()
    }
    const stop = installWindowVisibilityInterval({ run: () => poll(), intervalMs: REFRESH_MS })
    return () => {
      active.current = false
      stop()
    }
  }, [enabled])

  return {
    snapshot: enabled ? snapshot : null,
    error: enabled && error,
    busy: enabled && busy,
    refresh
  }
}
