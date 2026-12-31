import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

const ACTIVITY_BOT_FILTER_STORAGE_KEY = 'orca:activityBotFilter:v1'

const EMPTY_KEYS: readonly string[] = []
const listeners = createListenerSet()

let keys: readonly string[] = EMPTY_KEYS
let load: Promise<void> | null = null
let hydrated = false
let clearBeforeLoad = false
let pendingToggles: string[] = []
let writeChain: Promise<void> = Promise.resolve()

/** Authority that can prove a selected bot key is no longer valid. */
export type ActivityBotFilterAuthority = {
  hostCatalogAuthoritative: boolean
  pairedHostIds: ReadonlySet<string>
  authoritativePlaces: ReadonlySet<string>
  authoritativeBotKeys: ReadonlySet<string>
  pairedHostByInstallation: ReadonlyMap<string, string>
  computerPlaces: ReadonlyMap<string, string>
}

function decode(raw: string | null): readonly string[] {
  if (!raw) {
    return EMPTY_KEYS
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return EMPTY_KEYS
    }
    return [
      ...new Set(
        parsed.filter((value): value is string => typeof value === 'string' && value.length > 0)
      )
    ]
  } catch {
    return EMPTY_KEYS
  }
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index])
}

function toggleKey(current: readonly string[], key: string): readonly string[] {
  return current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
}

function persist(): void {
  const snapshot = keys
  writeChain = writeChain
    .then(() =>
      snapshot.length === 0
        ? AsyncStorage.removeItem(ACTIVITY_BOT_FILTER_STORAGE_KEY)
        : AsyncStorage.setItem(ACTIVITY_BOT_FILTER_STORAGE_KEY, JSON.stringify(snapshot))
    )
    .catch(() => undefined)
}

function setKeys(next: readonly string[]): void {
  const unique = [...new Set(next)]
  if (sameKeys(unique, keys)) {
    return
  }
  keys = unique
  listeners.notify()
  persist()
}

function ensureLoaded(): Promise<void> {
  if (load !== null) {
    return load
  }
  load = AsyncStorage.getItem(ACTIVITY_BOT_FILTER_STORAGE_KEY)
    .then((raw) => {
      if (hydrated) {
        return
      }
      const base = clearBeforeLoad ? EMPTY_KEYS : decode(raw)
      const next = pendingToggles.reduce(toggleKey, base)
      const hadPending = clearBeforeLoad || pendingToggles.length > 0
      clearBeforeLoad = false
      pendingToggles = []
      hydrated = true
      const changed = !sameKeys(next, keys)
      keys = next
      if (changed) {
        listeners.notify()
      }
      if (hadPending) {
        persist()
      }
    })
    .catch(() => {
      load = null
    })
  return load
}

function subscribe(listener: () => void): () => void {
  const unsubscribe = listeners.subscribe(listener)
  void ensureLoaded()
  return unsubscribe
}

const readKeys = (): readonly string[] => keys

export function useActivityBotFilter(): readonly string[] {
  return useSyncExternalStore(subscribe, readKeys, readKeys)
}

export function toggleActivityBotFilter(key: string): void {
  if (!hydrated) {
    pendingToggles.push(key)
    const next = toggleKey(keys, key)
    if (sameKeys(next, keys)) {
      return
    }
    keys = next
    listeners.notify()
    void ensureLoaded()
    return
  }
  setKeys(toggleKey(keys, key))
}

export function clearActivityBotFilter(): void {
  if (!hydrated) {
    clearBeforeLoad = true
    hydrated = true
    pendingToggles = []
    keys = EMPTY_KEYS
    listeners.notify()
    persist()
    return
  }
  setKeys([])
}

// A Home bot row key is `${placeKey}\nbot:${bot.id}` (home-bot-row-views.ts botRow).
// Local and relayed rows use placeKey = hostBotsKey(pairedHostId, executionHost) =
// `${pairedHostId}\n${executionHost}`; a relayed server with a known installation id uses
// `install:${installationId}`.
const BOT_KEY_MARKER = '\nbot:'

function botKeyPlace(key: string): string | null {
  const marker = key.indexOf(BOT_KEY_MARKER)
  return marker > 0 ? key.slice(0, marker) : null
}

function botKeyPairedHostId(
  key: string,
  pairedHostByInstallation: ReadonlyMap<string, string>
): string | null {
  const place = botKeyPlace(key)
  if (place === null) {
    return null
  }
  if (place.startsWith('install:')) {
    return pairedHostByInstallation.get(place.slice('install:'.length)) ?? null
  }
  const newline = place.indexOf('\n')
  return newline > 0 ? place.slice(0, newline) : null
}

function botKeyIsStale(key: string, authority: ActivityBotFilterAuthority): boolean {
  const place = botKeyPlace(key)
  if (place === null) {
    return false
  }
  if (authority.hostCatalogAuthoritative) {
    const pairedHostId = botKeyPairedHostId(key, authority.pairedHostByInstallation)
    if (pairedHostId !== null && !authority.pairedHostIds.has(pairedHostId)) {
      return true
    }
    // A catalog with no paired hosts proves every relayed installation is gone too.
    if (place.startsWith('install:') && authority.pairedHostIds.size === 0) {
      return true
    }
  }
  return authority.authoritativePlaces.has(place) && !authority.authoritativeBotKeys.has(key)
}

function migrateBotKey(key: string, authority: ActivityBotFilterAuthority): string {
  const marker = key.indexOf(BOT_KEY_MARKER)
  if (marker <= 0) {
    return key
  }
  const place = authority.computerPlaces.get(key.slice(0, marker))
  return place === undefined ? key : `${place}${key.slice(marker)}`
}

/** Drops selected keys only when authority proves a removed computer or a deleted bot. */
export function pruneActivityBotFilter(authority: ActivityBotFilterAuthority): boolean {
  if (!hydrated || keys.length === 0) {
    return false
  }
  const next = [
    ...new Set(
      keys
        .map((key) => migrateBotKey(key, authority))
        .filter((key) => !botKeyIsStale(key, authority))
    )
  ]
  if (sameKeys(next, keys)) {
    return false
  }
  setKeys(next)
  return true
}

/** Test support: reset module state between isolated store cases. */
export function resetActivityBotFilterForTests(): void {
  keys = EMPTY_KEYS
  load = null
  hydrated = false
  clearBeforeLoad = false
  pendingToggles = []
  writeChain = Promise.resolve()
}
