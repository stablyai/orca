import { useCallback, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'

// The Files tab's remembered worktree per bot, like the chat folds: each client keeps its own.
// The key is listed in the web shell's page-storage allowlist, or the page's write is refused.
export const EXPLORER_WORKTREE_STORAGE_KEY = 'orca:fileExplorerWorktrees'
const STORAGE_KEY = EXPLORER_WORKTREE_STORAGE_KEY

let picks: Record<string, string> = {}
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function load(): void {
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      // A pick made before the read landed wins over the stored one.
      const stored: Record<string, unknown> = raw ? JSON.parse(raw) : {}
      const read: Record<string, string> = {}
      for (const [key, value] of Object.entries(stored)) {
        if (typeof value === 'string') {
          read[key] = value
        }
      }
      picks = { ...read, ...picks }
      notify()
    })
    .catch(() => {})
}

function subscribe(listener: () => void): () => void {
  load()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The worktree the Files tab roots at for one bot; null forgets, falling back to the session's own. */
export function setBotExplorerWorktree(
  hostKey: string,
  botId: string,
  worktreeId: string | null
): void {
  const key = `${hostKey}\u0000${botId}`
  picks = { ...picks }
  if (worktreeId === null) {
    delete picks[key]
  } else {
    picks[key] = worktreeId
  }
  notify()
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(picks)).catch(() => {})
}

/** The owner's last Files-tab worktree for a bot on this host; undefined when they never switched. */
export function useBotExplorerWorktree(hostKey: string, botId: string): string | undefined {
  const getSnapshot = useCallback(() => picks[`${hostKey}\u0000${botId}`], [hostKey, botId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
