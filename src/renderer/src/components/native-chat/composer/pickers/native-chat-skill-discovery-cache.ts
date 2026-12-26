import type { SkillDiscoveryResult } from '../../../../../../shared/skills/discovery/skills'

const MAX_CACHED_CONTEXTS = 64
const noopUnsubscribe = (): void => {}

export type PaneDiscoveryCache = {
  get: (key: string) => SkillDiscoveryResult | undefined
  set: (key: string, result: SkillDiscoveryResult) => void
  delete: (key: string) => void
  subscribe: (key: string | null, listener: () => void) => () => void
}

/** Per-slot skill cache that notifies only listeners subscribed to the written context key. */
export function createPaneDiscoveryCache(): PaneDiscoveryCache {
  const entries = new Map<string, SkillDiscoveryResult>()
  const listenersByKey = new Map<string, Set<() => void>>()

  const notify = (key: string): void => {
    const listeners = listenersByKey.get(key)
    if (!listeners) {
      return
    }
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    get: (key) => entries.get(key),
    set: (key, result) => {
      if (entries.get(key) === result) {
        return
      }
      if (entries.has(key)) {
        entries.delete(key)
      }
      entries.set(key, result)
      if (entries.size > MAX_CACHED_CONTEXTS) {
        for (const oldestKey of entries.keys()) {
          if (!listenersByKey.has(oldestKey)) {
            entries.delete(oldestKey)
            break
          }
        }
      }
      notify(key)
    },
    delete: (key) => {
      if (!entries.delete(key)) {
        return
      }
      notify(key)
    },
    subscribe: (key, listener) => {
      if (!key) {
        return noopUnsubscribe
      }
      let listeners = listenersByKey.get(key)
      if (!listeners) {
        listeners = new Set()
        listenersByKey.set(key, listeners)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && listenersByKey.get(key) === listeners) {
          listenersByKey.delete(key)
        }
      }
    }
  }
}
