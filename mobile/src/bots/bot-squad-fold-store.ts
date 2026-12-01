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
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function load(): void {
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      folds = { ...normalizeBotSquadFolds(raw ? JSON.parse(raw) : {}), ...folds }
      notify()
    })
    .catch(() => {})
}

function subscribe(listener: () => void): () => void {
  load()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function mobileBotSquadFoldKey(hostKey: string, squadId: string): string {
  return `${hostKey}/${squadId}`
}

export function toggleMobileBotSquadFold(hostKey: string, squadId: string): void {
  const key = mobileBotSquadFoldKey(hostKey, squadId)
  const currentlyFolded = folds[key] === 'folded'
  folds = withBotSquadFold(folds, key, currentlyFolded ? 'open' : 'folded')
  notify()
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(folds)).catch(() => {})
}

const readFolds = (): Readonly<Record<string, BotSquadFold>> => folds

export function useMobileBotSquadFolds(): Readonly<Record<string, BotSquadFold>> {
  return useSyncExternalStore(subscribe, readFolds, readFolds)
}
