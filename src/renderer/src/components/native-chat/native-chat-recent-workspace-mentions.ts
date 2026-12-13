import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'orca.nativeChat.recentWorkspaceMentions'
const LIMIT = 10

type RecentWorkspaceState = {
  repos: readonly string[]
  worktrees: readonly string[]
}

const EMPTY: RecentWorkspaceState = { repos: [], worktrees: [] }

let cached: RecentWorkspaceState | null = null
const listeners = new Set<() => void>()

function read(): RecentWorkspaceState {
  if (cached) {
    return cached
  }
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const repos = 'repos' in raw && Array.isArray(raw.repos) ? raw.repos : []
      const worktrees = 'worktrees' in raw && Array.isArray(raw.worktrees) ? raw.worktrees : []
      cached = {
        repos: repos.filter((id): id is string => typeof id === 'string').slice(0, LIMIT),
        worktrees: worktrees.filter((id): id is string => typeof id === 'string').slice(0, LIMIT)
      }
      return cached
    }
  } catch {
    // Ignore storage read failures.
  }
  cached = EMPTY
  return cached
}

export function recordRecentWorkspaceMention(kind: 'repo' | 'worktree', key: string): void {
  const current = read()
  const list = kind === 'repo' ? current.repos : current.worktrees
  const updated = [key, ...list.filter((entry) => entry !== key)].slice(0, LIMIT)
  const next: RecentWorkspaceState =
    kind === 'repo'
      ? { repos: updated, worktrees: current.worktrees }
      : { repos: current.repos, worktrees: updated }
  cached = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Storage full or blocked: keep in-memory recency for this session.
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY) {
      cached = null
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useRecentWorkspaceMentions(): RecentWorkspaceState {
  return useSyncExternalStore(subscribe, read, () => EMPTY)
}
