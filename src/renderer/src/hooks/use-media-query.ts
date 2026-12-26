import { useCallback, useSyncExternalStore } from 'react'

type MediaQueryStore = {
  media: MediaQueryList
  snapshot: boolean
  subscribers: Set<() => void>
  dispose: () => void
}

// Share one MediaQueryList + change listener per query string across all mounted consumers.
const storesByQuery = new Map<string, MediaQueryStore>()

export function readMediaQuery(query: string): boolean {
  const existing = storesByQuery.get(query)
  if (existing) {
    return existing.snapshot
  }
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(query).matches
}

function subscribeMediaQuery(query: string, onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {}
  }
  let store = storesByQuery.get(query)
  if (!store) {
    const media = window.matchMedia(query)
    const subscribers = new Set<() => void>()
    const handleChange = (event: MediaQueryListEvent): void => {
      if (store) {
        store.snapshot = event.matches
      }
      for (const subscriber of Array.from(subscribers)) {
        subscriber()
      }
    }
    media.addEventListener('change', handleChange)
    store = {
      media,
      snapshot: media.matches,
      subscribers,
      dispose: () => media.removeEventListener('change', handleChange)
    }
    storesByQuery.set(query, store)
  }
  const activeStore = store
  activeStore.subscribers.add(onChange)
  return () => {
    activeStore.subscribers.delete(onChange)
    if (activeStore.subscribers.size === 0 && storesByQuery.get(query) === activeStore) {
      activeStore.dispose()
      storesByQuery.delete(query)
    }
  }
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeMediaQuery(query, onChange),
    [query]
  )
  const getSnapshot = useCallback(() => readMediaQuery(query), [query])
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}
