import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useEffect, useState, useSyncExternalStore } from 'react'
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

// Persist only the local visibility preference. No account data enters the settings sync.
const hiddenKey = 'orca.hideKimiApiMeter'
function subscribeVisibility(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(hiddenKey, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(hiddenKey, listener)
  }
}
function visible() {
  try {
    return window.localStorage.getItem(hiddenKey) !== '1'
  } catch {
    return false
  }
}
export function useKimiVisibility() {
  return useSyncExternalStore(subscribeVisibility, visible, () => false)
}
export function setKimiVisibility(show: boolean) {
  window.localStorage.setItem(hiddenKey, show ? '0' : '1')
  window.dispatchEvent(new Event(hiddenKey))
}
export function useKimiMeter(active: boolean, picked: string | null) {
  const show = useKimiVisibility()
  const balance = useKimiBalance(active && show && (picked === null || picked === 'local'))
  return balance?.configured ? balance : null
}

// A late IPC read must not restore a balance after the account changes or the view unmounts.
function subscribeToBalance(
  readBalance: KimiDesktopApi['read'],
  onChange: KimiDesktopApi['onChange'],
  refresh: KimiDesktopApi['refresh'],
  show: boolean,
  setSnapshot: (balance: KimiBalance | null) => void
) {
  let generation = 0
  let reading = false
  let mode: 'storage' | 'automatic' | null = null
  let stop: (() => void) | undefined

  function tick() {
    if (reading) {
      return
    }
    if (mode === 'storage') {
      // Skip the synchronous tick during installation: we just read the vault.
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
      value?.error === 'storage' ? 'storage' : show && canPollKimi(value) ? 'automatic' : null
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
    void readBalance(mode)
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
    setSnapshot(null)
  }
}

export function useKimiBalance(local: boolean) {
  const show = useKimiVisibility()
  const api = local ? getLocalKimiApi() : undefined
  const readBalance = api?.read
  const onChange = api?.onChange
  const refresh = api?.refresh
  const [snapshot, setSnapshot] = useState<KimiBalance | null>(null)
  useEffect(() => {
    if (!readBalance || !onChange || !refresh) {
      return
    }
    return subscribeToBalance(readBalance, onChange, refresh, show, setSnapshot)
  }, [readBalance, onChange, refresh, show])
  return api ? snapshot : null
}
