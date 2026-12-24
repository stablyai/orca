import { useCallback, useSyncExternalStore } from 'react'

// The right sidebar's remembered browse worktree per bot worktree, like the mobile Files tab's
// picks: each panel keeps its own, and the key names the panel so one bot's pick never leaks
// into another's. Desktop localStorage is app-private, so one key holds every panel's map.
const STORAGE_KEY = 'orca:desktopFileExplorerWorktrees'

let picks: Record<string, string> = {}
let loaded = false
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parsePicks(raw: string | null): Record<string, string> {
  if (!raw) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!isRecord(parsed)) {
    return {}
  }
  const map: Record<string, string> = {}
  for (const [worktreeId, pickedId] of Object.entries(parsed)) {
    if (typeof pickedId === 'string' && pickedId.length > 0) {
      map[worktreeId] = pickedId
    }
  }
  return map
}

function readStorage(): Record<string, string> {
  try {
    return parsePicks(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    return {}
  }
}

function load(): void {
  loading ??= Promise.resolve().then(() => {
    // A pick made before the read landed wins over the stored one.
    const read = readStorage()
    picks = { ...read, ...picks }
    loaded = true
    notify()
  })
}

function subscribe(listener: () => void): () => void {
  if (!loaded) {
    void load()
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function writeStorage(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(picks))
  } catch {
    // A full or blocked store drops the memory of the pick, not the pick itself.
  }
}

/** Remember which worktree one panel browses; null restores that panel's own worktree. */
export function setBrowseFileExplorerWorktree(worktreeId: string, pickedId: string | null): void {
  if (!worktreeId) {
    return
  }
  const next: Record<string, string> = { ...picks }
  if (pickedId === null) {
    delete next[worktreeId]
  } else {
    next[worktreeId] = pickedId
  }
  picks = next
  notify()
  writeStorage()
}

/** The panel's remembered browse worktree; undefined when it never switched. */
export function useBrowseFileExplorerWorktree(worktreeId: string | null): string | undefined {
  const getSnapshot = useCallback(() => {
    if (!loaded && !loading) {
      load()
    }
    return worktreeId ? picks[worktreeId] : undefined
  }, [worktreeId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Test seam: reset the remembered picks and the load gate between cases. */
export function __resetBrowseFileExplorerWorktreeForTests(initial?: Record<string, string>): void {
  picks = initial ? { ...initial } : {}
  loaded = Boolean(initial)
  loading = null
}
