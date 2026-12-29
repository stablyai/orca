import { useMemo, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const listeners = new Map<string, Set<() => void>>()
const unsaved = new Map<string, string | null>()

export type QuickCommandPin = {
  commandKey: string | null
  toggle: (commandKey: string) => void
}

// A group id can recur in another workspace or on another host.
export function quickCommandPinKey(
  hostId: ExecutionHostId,
  worktreeId: string,
  groupId: string
): string {
  return `orca.quickCommandPin:${JSON.stringify([hostId, worktreeId, groupId])}`
}

// A recreated root group can reuse its id. Capture its owner now and notify after the state change.
export function prepareGroupPinRemoval(
  state: WorktreeRuntimeOwnerState,
  worktreeId: string,
  groupId: string
): () => void {
  const hostId = getExecutionHostIdForWorktree(state, worktreeId)
  const key = quickCommandPinKey(hostId, worktreeId, groupId)
  return () => saveQuickCommandPin(key, null)
}

function readPin(key: string): string | null {
  if (unsaved.has(key)) {
    return unsaved.get(key) ?? null
  }
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function onStorage({ key, storageArea }: StorageEvent): void {
  try {
    if (storageArea && storageArea !== window.localStorage) {
      return
    }
  } catch {
    // The storage getter itself can be blocked. Keep this window's fallback.
    return
  }
  // A committed change from another window supersedes even a failed write for a hidden group.
  if (key === null) {
    unsaved.clear()
    listeners.forEach((current) => current.forEach((update) => update()))
  } else {
    unsaved.delete(key)
    listeners.get(key)?.forEach((update) => update())
  }
  syncStorageListener()
}

function syncStorageListener(): void {
  if (typeof window === 'undefined') {
    return
  }
  if (listeners.size || unsaved.size) {
    window.addEventListener('storage', onStorage)
  } else {
    window.removeEventListener('storage', onStorage)
  }
}

export function saveQuickCommandPin(key: string, commandKey: string | null): void {
  try {
    if (commandKey === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, commandKey)
    }
    unsaved.delete(key)
  } catch {
    // Keep the choice in this window when storage is unavailable.
    unsaved.set(key, commandKey)
  }
  syncStorageListener()
  listeners.get(key)?.forEach((update) => update())
}

function createPinSource(key: string | null) {
  let value = key ? readPin(key) : null
  return {
    read: () => value,
    subscribe(listener: () => void) {
      if (!key) {
        return subscribeToNothing()
      }
      const update = (): void => {
        value = readPin(key)
        listener()
      }
      const current = listeners.get(key) ?? new Set<() => void>()
      listeners.set(key, current)
      current.add(update)
      syncStorageListener()
      update()
      return () => {
        current.delete(update)
        if (current.size === 0) {
          listeners.delete(key)
        }
        syncStorageListener()
      }
    }
  }
}

export function useQuickCommandPin(key: string | null): QuickCommandPin | null {
  const source = useMemo(() => createPinSource(key), [key])
  const commandKey = useSyncExternalStore(source.subscribe, source.read)
  return key
    ? {
        commandKey,
        toggle: (next) => saveQuickCommandPin(key, next === commandKey ? null : next)
      }
    : null
}
