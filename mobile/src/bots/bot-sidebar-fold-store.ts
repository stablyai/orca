import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'

export type MobileBotSidebarFold = 'open' | 'folded'

// Device-local Bot folder and room folds on Orca Mobile; never forwarded to paired hosts.
const STORAGE_KEY = 'orca.bots.sidebarFolds'
const DISALLOWED_CHARS = /[\p{Cc}\p{Cf}]/u

let folds: Record<string, MobileBotSidebarFold> = {}
let loaded = false
let loading: Promise<boolean> | null = null
let writeChain: Promise<void> = Promise.resolve()
const dirtyKeys = new Set<string>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function normalizeFolds(value: unknown): Record<string, MobileBotSidebarFold> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const normalized: Record<string, MobileBotSidebarFold> = {}
  for (const [key, fold] of Object.entries(value)) {
    if (key.trim() && !DISALLOWED_CHARS.test(key) && (fold === 'open' || fold === 'folded')) {
      normalized[key] = fold
    }
  }
  return normalized
}

function parseStoredFolds(raw: string | null): Record<string, MobileBotSidebarFold> {
  if (!raw) {
    return {}
  }
  try {
    return normalizeFolds(JSON.parse(raw))
  } catch {
    return {}
  }
}

function load(): Promise<boolean> {
  if (loaded) {
    return Promise.resolve(true)
  }
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      const merged: Record<string, MobileBotSidebarFold> = { ...parseStoredFolds(raw) }
      // Preserve any toggles made before AsyncStorage finished hydrating.
      for (const key of dirtyKeys) {
        if (key in folds) {
          merged[key] = folds[key]
        } else {
          delete merged[key]
        }
      }
      folds = merged
      loaded = true
      notify()
      return true
    })
    .catch(() => {
      loading = null
      return false
    })
  return loading
}

function subscribe(listener: () => void): () => void {
  void load()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function mobileBotSidebarFoldKey(hostKey: string, foldKey: string): string {
  return `${hostKey}/${foldKey}`
}

export function toggleMobileBotSidebarFold(hostKey: string, foldKey: string): void {
  const key = mobileBotSidebarFoldKey(hostKey, foldKey)
  const currentlyFolded = folds[key] === 'folded'
  setMobileBotSidebarFold(key, currentlyFolded ? 'open' : 'folded')
}

/** Unfolds a folder or room (idempotent), e.g. before opening a flat search result inside it. */
export function openMobileBotSidebarFold(hostKey: string, foldKey: string): void {
  const key = mobileBotSidebarFoldKey(hostKey, foldKey)
  if (folds[key] === 'open' || (loaded && folds[key] === undefined)) {
    return
  }
  setMobileBotSidebarFold(key, 'open')
}

function setMobileBotSidebarFold(key: string, fold: MobileBotSidebarFold): void {
  folds = { ...folds, [key]: fold }
  dirtyKeys.add(key)
  notify()
  writeChain = writeChain
    .then(async () => {
      if (await load()) {
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(folds))
      }
    })
    .catch(() => {})
}

const readFolds = (): Readonly<Record<string, MobileBotSidebarFold>> => folds

export function useMobileBotSidebarFolds(): Readonly<Record<string, MobileBotSidebarFold>> {
  return useSyncExternalStore(subscribe, readFolds, readFolds)
}
