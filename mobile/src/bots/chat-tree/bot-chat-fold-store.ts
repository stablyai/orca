import { useCallback, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  botChatFoldKey,
  normalizeBotChatFolds,
  withBotChatFold,
  type BotChatFold
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree'

// The phone's manual chat folds, kept like the desktop's (each client keeps its own) and read by every Activity sheet.
const STORAGE_KEY = 'orca.bots.chatFolds'

let folds: Record<string, BotChatFold> = {}
let loading: Promise<void> | null = null
let saving = Promise.resolve()
let dirty = false
// Tracks pre-hydration edits (including null clears); becomes null once storage is read.
let pending: Map<string, BotChatFold | null> | null = new Map()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function persist(): void {
  dirty = true
  saving = saving
    .then(load)
    .then(() => {
      if (pending || !dirty) {
        return
      }
      dirty = false
      return AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(folds))
    })
    .catch(() => {})
}

function load(): Promise<void> {
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      let next: Record<string, BotChatFold> = {}
      try {
        next = normalizeBotChatFolds(raw ? JSON.parse(raw) : {})
      } catch {}
      for (const [key, fold] of pending ?? []) {
        next = withBotChatFold(next, key, fold)
      }
      folds = next
      pending = null
      notify()
      if (dirty) {
        persist()
      }
    })
    .catch(() => {
      loading = null
    })
  return loading
}

function subscribe(listener: () => void): () => void {
  void load()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setBotChatFold(
  hostKey: string,
  botId: string,
  chatId: string,
  fold: BotChatFold | null
): void {
  const key = botChatFoldKey(hostKey, botId, chatId)
  folds = withBotChatFold(folds, key, fold)
  if (pending) {
    pending.delete(key)
    pending.set(key, fold)
  }
  notify()
  persist()
}

const readFolds = (): Readonly<Record<string, BotChatFold>> => folds

/** Every fold this phone keeps, by `botChatFoldKey`, for the host list's chat rows. */
export function useBotChatFolds(): Readonly<Record<string, BotChatFold>> {
  return useSyncExternalStore(subscribe, readFolds, readFolds)
}

/** The owner's fold for one chat of a bot on this host; undefined when they never set one. */
export function useBotChatFold(
  hostKey: string,
  botId: string,
  chatId: string
): BotChatFold | undefined {
  const getSnapshot = useCallback(
    () => folds[botChatFoldKey(hostKey, botId, chatId)],
    [hostKey, botId, chatId]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
