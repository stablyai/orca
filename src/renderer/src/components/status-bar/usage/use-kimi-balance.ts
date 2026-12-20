import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useEffect, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  canPollKimi,
  type KimiBalance,
  type KimiDesktopApi
} from '../../../../../shared/agent-usage/kimi-api'

/** The web bridge fabricates callable proxies for missing properties. Check membership first. */
export function getLocalKimiApi() {
  return typeof window !== 'undefined' &&
    window.api &&
    !isWebClientLocation() &&
    'kimiApi' in window.api
    ? window.api.kimiApi
    : undefined
}

// Only v1 vaults need the old renderer preference. A saved vault mode always wins.
function legacyMode() {
  try {
    return window.localStorage.getItem('orca.hideKimiApiMeter') === '1'
      ? 'legacy-hidden'
      : undefined
  } catch {
    return 'legacy-hidden'
  }
}

export function useKimiMeter(active: boolean, picked: string | null) {
  const balance = useKimiBalance(active && (picked === null || picked === 'local'))
  return balance?.configured && !balance.hidden ? balance : null
}

// A late IPC read must not restore a balance after the account changes or the view unmounts.
function subscribeToBalance(
  readBalance: KimiDesktopApi['read'],
  onChange: KimiDesktopApi['onChange'],
  refresh: KimiDesktopApi['refresh'],
  setSnapshot: (balance: KimiBalance | null | undefined) => void
) {
  let generation = 0
  let reading = false
  let mode: 'recovery' | 'automatic' | null = null
  let stop: (() => void) | undefined

  function tick() {
    if (reading) {
      return
    }
    if (mode === 'recovery') {
      // Wait for the next visible tick instead of retrying a failed IPC immediately.
      if (stop) {
        read()
      }
      return
    }
    const current = generation
    void refresh(false).catch(() => {
      if (current === generation) {
        update(null)
      }
    })
  }
  function update(value: KimiBalance | null) {
    setSnapshot(value)
    const next =
      !value || value.error === 'storage' ? 'recovery' : canPollKimi(value) ? 'automatic' : null
    if (mode === next) {
      return
    }
    stop?.()
    stop = undefined
    mode = next
    if (mode) {
      stop = installWindowVisibilityInterval({ intervalMs: 60_000, run: tick })
    }
  }
  function read(mode?: 'snapshot') {
    const current = ++generation
    reading = true
    void readBalance(mode ?? legacyMode())
      .catch(() => null)
      .then((value) => {
        if (generation === current) {
          reading = false
          update(value)
        }
      })
  }
  // Notifications must not probe a flaky vault and trigger another notification.
  const unsubscribe = onChange(() => read('snapshot'))
  read()
  return () => {
    generation++
    stop?.()
    unsubscribe()
    setSnapshot(undefined)
  }
}

export function useKimiBalance(local: boolean) {
  const api = local ? getLocalKimiApi() : undefined
  const readBalance = api?.read
  const onChange = api?.onChange
  const refresh = api?.refresh
  // Undefined is the initial read in progress. Null means IPC failed.
  const [snapshot, setSnapshot] = useState<KimiBalance | null>()
  useEffect(() => {
    if (!readBalance || !onChange || !refresh) {
      return
    }
    return subscribeToBalance(readBalance, onChange, refresh, setSnapshot)
  }, [readBalance, onChange, refresh])
  return api ? snapshot : null
}
