import { useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import type { AppState } from '@/store/types'
import { selectAllKnownWorkspaceStatuses } from '@/store/workspaces/status/host-workspace-status-columns'

const KEY = 'orca.sidebar.hiddenStatusesByProject'
type Preferences = ReadonlyMap<string, ReadonlySet<string>>
const listeners = createListenerSet()
let snapshot: Preferences | undefined

export function parseProjectStatusPreferences(raw: string | null): Preferences {
  const projects = new Map<string, Set<string>>()
  try {
    const saved: unknown = JSON.parse(raw ?? '{}')
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [key, value] of Object.entries(saved)) {
        if (Array.isArray(value)) {
          const ids = value.filter((id): id is string => typeof id === 'string' && id.length > 0)
          if (ids.length > 0) {
            projects.set(key, new Set(ids))
          }
        }
      }
    }
  } catch {
    // A damaged preference must never make a project inaccessible.
  }
  return projects
}

export function readProjectStatusPreferences(): Preferences {
  try {
    return parseProjectStatusPreferences(localStorage.getItem(KEY))
  } catch {
    return new Map()
  }
}

// Only subscribers receive storage events that invalidate the React snapshot.
function getSnapshot(): Preferences {
  return (snapshot ??= readProjectStatusPreferences())
}

function onStorage(event: StorageEvent) {
  if (event.key === KEY || event.key === null) {
    snapshot = undefined
    listeners.notify()
  }
}

let subscribers = 0
function subscribe(listener: () => void) {
  if (++subscribers === 1) {
    window.addEventListener('storage', onStorage)
    snapshot = undefined
  }
  const unsubscribe = listeners.subscribe(listener)
  return () => {
    unsubscribe()
    if (--subscribers === 0) {
      window.removeEventListener('storage', onStorage)
      snapshot = undefined
    }
  }
}

export function useProjectStatusPreferences(): Preferences {
  return useSyncExternalStore(subscribe, getSnapshot)
}

function save(change: (next: Map<string, ReadonlySet<string>>) => void): boolean {
  try {
    // Another window may have changed a different project since this menu opened.
    const next = new Map(parseProjectStatusPreferences(localStorage.getItem(KEY)))
    change(next)
    if (next.size === 0) {
      localStorage.removeItem(KEY)
    } else {
      localStorage.setItem(
        KEY,
        JSON.stringify(Object.fromEntries(Array.from(next, ([key, ids]) => [key, [...ids]])))
      )
    }
    snapshot = next
  } catch {
    return false
  }
  listeners.notify()
  return true
}

export function setProjectStatusVisibility(
  project: string,
  status?: { id: string; visible: boolean }
): boolean {
  return save((next) => {
    const ids = new Set(next.get(project))
    if (status?.visible) {
      ids.delete(status.id)
    } else if (status) {
      ids.add(status.id)
    }
    if (status && ids.size) {
      next.set(project, ids)
    } else {
      next.delete(project)
    }
  })
}

type StatusCatalogs = Pick<AppState, 'workspaceStatuses' | 'hostWorkspaceStatuses'>

export function forgetRemovedStatuses(previous: StatusCatalogs, current: StatusCatalogs): boolean {
  const removed = new Set(previous.workspaceStatuses.map((status) => status.id))
  for (const [host, statuses] of Object.entries(previous.hostWorkspaceStatuses)) {
    // A retired peer or missing catalog says nothing about which columns it deleted.
    if (current.hostWorkspaceStatuses[host]?.length) {
      for (const status of statuses) {
        removed.add(status.id)
      }
    }
  }
  for (const status of selectAllKnownWorkspaceStatuses(current)) {
    removed.delete(status.id)
  }
  if (!removed.size) {
    return true
  }
  return save((next) => {
    for (const [key, ids] of next) {
      const kept = new Set([...ids].filter((id) => !removed.has(id)))
      if (kept.size) {
        next.set(key, kept)
      } else {
        next.delete(key)
      }
    }
  })
}
