import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { botFavoritesStorageKey } from '../mobile-web-shell/page-storage/page-storage-keys'
import {
  persistMirrored,
  readMirroredKeyOrStore,
  subscribeMirroredKey
} from '../storage/mirrored-storage-keys'

export type MobileBotFavorites = { keys: ReadonlySet<string>; only: boolean }
export type MobileBotFavorite = { pairedHostId: string; key: string }

const HOME_FILTER = 'orca:homeBotFavoritesOnly'
const EMPTY: MobileBotFavorites = { keys: new Set(), only: false }
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<string, MobileBotFavorites> = new Map()
const loading = new Map<string, Promise<void>>()
const writes = new Map<string, Promise<void>>()

function decode(raw: string | null): MobileBotFavorites {
  if (!raw) {
    return EMPTY
  }
  try {
    const data = JSON.parse(raw)
    if (Array.isArray(data?.keys)) {
      return {
        keys: new Set(data.keys.filter((key: unknown) => typeof key === 'string')),
        only: data.only === true
      }
    }
  } catch {
    return EMPTY
  }
  return EMPTY
}

function publish(key: string, value: MobileBotFavorites): void {
  snapshot = new Map(snapshot).set(key, value)
  listeners.forEach((listener) => listener())
}

function load(key: string): Promise<void> {
  if (snapshot.has(key)) {
    return Promise.resolve()
  }
  const pending = loading.get(key)
  if (pending) {
    return pending
  }
  const read = readMirroredKeyOrStore(key)
    .then((raw) => {
      if (!snapshot.has(key)) {
        publish(key, decode(raw))
      }
    })
    .finally(() => loading.delete(key))
  loading.set(key, read)
  return read
}

// Serialize changes per computer so a quick second tap cannot replace an earlier save.
function change(key: string, update: (current: MobileBotFavorites) => MobileBotFavorites): void {
  const write = (writes.get(key) ?? load(key))
    .then(async () => {
      const next = update(snapshot.get(key) ?? EMPTY)
      publish(key, next)
      await persistMirrored(key, JSON.stringify({ keys: [...next.keys], only: next.only }))
    })
    .catch(() => {
      // Older host pages can still keep a session-local choice.
    })
    .finally(() => {
      if (writes.get(key) === write) {
        writes.delete(key)
      }
    })
  writes.set(key, write)
}

export function toggleBotFavorite({ pairedHostId, key }: MobileBotFavorite): void {
  change(botFavoritesStorageKey(pairedHostId), (current) => {
    const keys = new Set(current.keys)
    if (!keys.delete(key)) {
      keys.add(key)
    }
    return { keys, only: current.only && keys.size > 0 }
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useIsBotFavorite(row: MobileBotFavorite | undefined): boolean {
  const read = () =>
    !!row && !!snapshot.get(botFavoritesStorageKey(row.pairedHostId))?.keys.has(row.key)
  return useSyncExternalStore(subscribe, read, read)
}

const readSnapshot = () => snapshot

export function setHostFavoritesOnly(hostId: string, only: boolean): void {
  change(botFavoritesStorageKey(hostId), (current) => ({ ...current, only }))
}

/** Home combines paired computers. Each host page can read only its own stars. */
export function useMobileBotFavorites(scope: readonly string[] | string | undefined) {
  const state = useSyncExternalStore(subscribe, readSnapshot, readSnapshot)
  const filterKey = typeof scope === 'string' ? botFavoritesStorageKey(scope) : HOME_FILTER
  const sources = useMemo(
    () => (typeof scope === 'string' ? [scope] : (scope ?? [])).map(botFavoritesStorageKey),
    [scope]
  )
  useEffect(() => {
    const stops = [...new Set([...sources, filterKey])].map((key) => {
      void load(key).catch(() => {})
      return subscribeMirroredKey(key, (raw, source) => {
        if (source === 'page') {
          publish(key, decode(raw))
        }
      })
    })
    return () => stops.forEach((stop) => stop())
  }, [sources, filterKey])
  const keys = useMemo(
    () => new Set(sources.flatMap((key) => [...(state.get(key) ?? EMPTY).keys])),
    [sources, state]
  )
  const savedOnly = state.get(filterKey)?.only === true
  // A cold start can load the filter before the last paired computer's favorites.
  useEffect(() => {
    if (
      filterKey === HOME_FILTER &&
      savedOnly &&
      !keys.size &&
      sources.length > 0 &&
      sources.every((key) => state.has(key)) &&
      !writes.has(HOME_FILTER)
    ) {
      change(HOME_FILTER, () => EMPTY)
    }
  }, [filterKey, savedOnly, keys, sources, state])
  return {
    keys,
    only: keys.size > 0 && savedOnly,
    setOnly: (value: boolean) => change(filterKey, (current) => ({ ...current, only: value }))
  }
}
