import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  normalizeBotSquadFolds,
  withBotSquadFold,
  type BotSquadFold
} from '../../../src/shared/bots/bot-squads'

// Device-local squad folds on Orca Mobile; never forwarded to paired hosts.
const STORAGE_KEY = 'orca.bots.squadFolds'

let folds: Record<string, BotSquadFold> = {}
let persistedFolds: Record<string, BotSquadFold> = {}
let loaded = false
let loading: Promise<boolean> | null = null
let writeChain: Promise<void> = Promise.resolve()
const dirtyKeys = new Set<string>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function parseStoredFolds(raw: string | null): Record<string, BotSquadFold> {
  if (!raw) {
    return {}
  }
  try {
    return normalizeBotSquadFolds(JSON.parse(raw))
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
      const stored = parseStoredFolds(raw)
      persistedFolds = stored
      const merged: Record<string, BotSquadFold> = { ...stored }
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

export function mobileBotSquadFoldKey(hostKey: string, squadId: string): string {
  return `${hostKey}/${squadId}`
}

export function setMobileBotSquadFold(hostKey: string, squadId: string, fold: BotSquadFold): void {
  const key = mobileBotSquadFoldKey(hostKey, squadId)
  // Short-circuit only once this value is confirmed persisted, so a failed write retries on the next call.
  if (loaded && folds[key] === fold && persistedFolds[key] === fold) {
    return
  }
  if (folds[key] !== fold) {
    folds = withBotSquadFold(folds, key, fold)
    notify()
  }
  dirtyKeys.add(key)
  writeChain = writeChain
    .then(async () => {
      if (await load()) {
        const snapshot = { ...folds }
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
        persistedFolds = snapshot
      }
    })
    .catch(() => {})
}

/** Idempotently expands a Squad (never toggles an already-open Squad closed). */
export function openMobileBotSquadFold(hostKey: string, squadId: string): void {
  setMobileBotSquadFold(hostKey, squadId, 'open')
}

export function toggleMobileBotSquadFold(hostKey: string, squadId: string): void {
  const key = mobileBotSquadFoldKey(hostKey, squadId)
  const currentlyFolded = folds[key] === 'folded'
  setMobileBotSquadFold(hostKey, squadId, currentlyFolded ? 'open' : 'folded')
}

const readFolds = (): Readonly<Record<string, BotSquadFold>> => folds

export function useMobileBotSquadFolds(): Readonly<Record<string, BotSquadFold>> {
  return useSyncExternalStore(subscribe, readFolds, readFolds)
}
