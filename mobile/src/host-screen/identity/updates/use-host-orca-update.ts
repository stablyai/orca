import { useCallback, useSyncExternalStore } from 'react'
import {
  readHostOrcaUpdateState,
  subscribeHostOrcaUpdate,
  subscribeHostOrcaUpdates,
  type HostOrcaUpdate
} from './host-orca-update'
import { isHostOrcaUpdateWaiting, subscribeHostOrcaUpdateWaiting } from './host-orca-update-run'

/** The version a restart the phone asked for is heading to, while the computer is away. */
export function useHostOrcaRestartingTo(key: string): string | null {
  const restartingTo = (): string | null => {
    const entry = readHostOrcaUpdateState(key).entry
    return entry?.phase === 'restarting' ? entry.targetVersion : null
  }
  return useSyncExternalStore(useKeySubscription(key), restartingTo, restartingTo)
}

/** The keys among these whose update passes `due`, joined by newlines: a string, so only a change in
 *  that set re-renders. */
export function useDueHostOrcaUpdateKeys(
  keys: readonly string[],
  due: (update: HostOrcaUpdate) => boolean
): string {
  const dueKeys = (): string => keys.filter((key) => due(readHostOrcaUpdateState(key))).join('\n')
  return useSyncExternalStore(subscribeHostOrcaUpdates, dueKeys, dueKeys)
}

export function useHostOrcaUpdate(key: string): HostOrcaUpdate {
  const snapshot = (): HostOrcaUpdate => readHostOrcaUpdateState(key)
  return useSyncExternalStore(useKeySubscription(key), snapshot, snapshot)
}

/** Whether this update's restart waits until nothing it would stop is running. */
export function useHostOrcaUpdateWaiting(key: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => subscribeHostOrcaUpdateWaiting(key, listener),
    [key]
  )
  const waiting = (): boolean => isHostOrcaUpdateWaiting(key)
  return useSyncExternalStore(subscribe, waiting, waiting)
}

function useKeySubscription(key: string): (listener: () => void) => () => void {
  return useCallback((listener: () => void) => subscribeHostOrcaUpdate(key, listener), [key])
}
