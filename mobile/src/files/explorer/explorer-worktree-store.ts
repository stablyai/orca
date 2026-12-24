import { useCallback, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'

// The Files tab's remembered worktree per bot on one host, like the chat folds: each client keeps its
// own. The key names its host, so one host's page never reads another's pick, and it sits under the
// web shell's page-storage prefix, because a page's store is the app's.
const STORAGE_PREFIX = 'orca:fileExplorerWorktrees:'

/** The key one host's Files-tab picks live under. */
export function explorerWorktreeStorageKey(hostId: string): string {
  return `${STORAGE_PREFIX}${hostId}`
}

let picks: Record<string, Record<string, string>> = {}
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function parsePicks(raw: string): Record<string, string> | null {
  const parsed: unknown = raw ? JSON.parse(raw) : {}
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const map: Record<string, string> = {}
  for (const [botId, id] of Object.entries(parsed)) {
    if (typeof id === 'string') {
      map[botId] = id
    }
  }
  return map
}

function load(): void {
  loading ??= AsyncStorage.getAllKeys()
    .then((keys) => AsyncStorage.multiGet(keys.filter((key) => key.startsWith(STORAGE_PREFIX))))
    .then((pairs) => {
      // A pick made before the read landed wins over the stored one.
      const read: Record<string, Record<string, string>> = {}
      for (const [key, value] of pairs) {
        if (value === null) {
          continue
        }
        const map = parsePicks(value)
        if (map) {
          read[key.slice(STORAGE_PREFIX.length)] = map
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

/** Remember the worktree the Files tab roots at for one bot; null forgets it. */
export function setBotExplorerWorktree(hostId: string, botId: string, id: string | null): void {
  const host = { ...picks[hostId] }
  if (id === null) {
    delete host[botId]
  } else {
    host[botId] = id
  }
  picks = { ...picks, [hostId]: host }
  notify()
  void AsyncStorage.setItem(explorerWorktreeStorageKey(hostId), JSON.stringify(host)).catch(
    () => {}
  )
}

/** The owner's last Files-tab worktree for a bot on this host; undefined when they never switched. */
export function useBotExplorerWorktree(hostId: string, botId: string): string | undefined {
  const getSnapshot = useCallback(() => picks[hostId]?.[botId], [hostId, botId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
