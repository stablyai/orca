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
  setSnapshot: (balance: KimiBalance | null) => void
) {
  let generation = 0
  const read = () => {
    const current = ++generation
    void readBalance()
      .then((value) => {
        if (generation === current) {
          setSnapshot(value)
        }
      })
      .catch(() => {
        if (generation === current) {
          setSnapshot(null)
        }
      })
  }
  const unsubscribe = onChange(read)
  read()
  return () => {
    generation++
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
    if (!readBalance || !onChange) {
      return
    }
    return subscribeToBalance(readBalance, onChange, setSnapshot)
  }, [readBalance, onChange])
  const polling = canPollKimi(snapshot)
  useEffect(() => {
    if (!show || !refresh || !polling) {
      return
    }
    return installWindowVisibilityInterval({
      intervalMs: 60_000,
      run: () => {
        void refresh(false).catch(() => setSnapshot(null))
      }
    })
  }, [show, refresh, polling])
  return api ? snapshot : null
}
