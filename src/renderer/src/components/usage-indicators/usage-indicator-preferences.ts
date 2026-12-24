import { useSyncExternalStore } from 'react'
import {
  parseUsagePaceColorThresholds,
  parseUsageWindowChoice,
  serializeUsagePaceColorThresholds,
  USAGE_PACE_COLOR_THRESHOLDS_KEY,
  USAGE_WINDOW_CHOICE_KEY,
  type UsagePaceColorThresholds,
  type UsageWindowChoice
} from '../../../../shared/agent-usage/display/usage-pace'

type Store<T> = { use: () => T; set: (next: T) => void }

/** A device-local usage preference shared by the rail rings and every composer meter, live across windows. */
function createStore<T>(
  key: string,
  parse: (raw: string | null) => T,
  serialize: (value: T) => string
): Store<T> {
  const read = (): string | null => {
    try {
      return typeof window === 'undefined' ? null : window.localStorage.getItem(key)
    } catch {
      return null
    }
  }
  let raw = read()
  let value = parse(raw)
  const listeners = new Set<() => void>()
  const publish = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    const onStorage = (event: StorageEvent): void => {
      if (event.key === key && event.newValue !== raw) {
        raw = event.newValue
        value = parse(raw)
        publish()
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
      listeners.delete(listener)
      window.removeEventListener('storage', onStorage)
    }
  }
  const snapshot = (): T => value
  return {
    use: () => useSyncExternalStore(subscribe, snapshot, snapshot),
    set: (next) => {
      raw = serialize(next)
      value = parse(raw)
      try {
        window.localStorage.setItem(key, raw)
      } catch {
        // Unpersisted, the choice still applies for this session.
      }
      publish()
    }
  }
}

const windowChoice = createStore<UsageWindowChoice>(
  USAGE_WINDOW_CHOICE_KEY,
  parseUsageWindowChoice,
  (value) => value
)
const paceThresholds = createStore<UsagePaceColorThresholds>(
  USAGE_PACE_COLOR_THRESHOLDS_KEY,
  parseUsagePaceColorThresholds,
  serializeUsagePaceColorThresholds
)

export const useUsageWindowChoice = windowChoice.use
export const setUsageWindowChoice = windowChoice.set
export const useUsagePaceColorThresholds = paceThresholds.use
export const setUsagePaceColorThresholds = paceThresholds.set
