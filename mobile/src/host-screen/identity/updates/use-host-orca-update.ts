import { useSyncExternalStore } from 'react'
import {
  readHostOrcaUpdateState,
  subscribeHostOrcaUpdates,
  type HostOrcaUpdate
} from './host-orca-update'

/** The version a restart the phone asked for is heading to, while the computer is away. */
export function useHostOrcaRestartingTo(key: string): string | null {
  const restartingTo = (): string | null => {
    const entry = readHostOrcaUpdateState(key).entry
    return entry?.phase === 'restarting' ? entry.targetVersion : null
  }
  return useSyncExternalStore(subscribeHostOrcaUpdates, restartingTo, restartingTo)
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
  return useSyncExternalStore(subscribeHostOrcaUpdates, snapshot, snapshot)
}
