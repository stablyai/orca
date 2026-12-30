import { useMemo, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import type { AppState } from '@/store/types'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  sameRuntimeHostRegistration,
  type CatalogEnvironment
} from '@/store/slices/runtime-status/runtime-environment-peer-replacement'

const KEY = 'orca.sidebar.hiddenStatusesByProject'
type Preferences = ReadonlyMap<string, ReadonlySet<string>>
const listeners = createListenerSet()

export function parseProjectStatusPreferences(raw: string | null): Map<string, Set<string>> {
  const projects = new Map<string, Set<string>>()
  try {
    const saved: unknown = JSON.parse(raw ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return projects
    }
    for (const [key, value] of Object.entries(saved)) {
      if (!Array.isArray(value)) {
        continue
      }
      const ids = value.filter((id): id is string => typeof id === 'string' && id.length > 0)
      if (ids.length) {
        projects.set(key, new Set(ids))
      }
    }
  } catch {
    // A damaged preference must never make a project inaccessible.
  }
  return projects
}

function readSavedFilters(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function readProjectStatusPreferences(): Preferences {
  return parseProjectStatusPreferences(readSavedFilters())
}

function subscribe(listener: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === KEY || event.key === null) {
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  const unsubscribe = listeners.subscribe(listener)
  return () => {
    window.removeEventListener('storage', onStorage)
    unsubscribe()
  }
}

export function useProjectStatusPreferences(): Preferences {
  const saved = useSyncExternalStore(subscribe, readSavedFilters)
  return useMemo(() => parseProjectStatusPreferences(saved), [saved])
}

function save(change: (next: Map<string, Set<string>>) => void): boolean {
  try {
    // Another window may have changed a different project since the menu opened.
    const previous = localStorage.getItem(KEY)
    const next = parseProjectStatusPreferences(previous)
    change(next)
    const saved = next.size
      ? JSON.stringify(Object.fromEntries(Array.from(next, ([key, ids]) => [key, [...ids]])))
      : null
    if (saved === previous) {
      return true
    }
    if (saved === null) {
      localStorage.removeItem(KEY)
    } else {
      localStorage.setItem(KEY, saved)
    }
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
    if (!status) {
      next.delete(project)
      return
    }
    const ids = next.get(project) ?? new Set<string>()
    if (!status.visible) {
      next.set(project, ids.add(status.id))
    } else if (ids.delete(status.id) && !ids.size) {
      next.delete(project)
    }
  })
}

type StatusCatalogs = Pick<
  AppState,
  | 'persistedUIReady'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'workspaceStatuses'
  | 'hostWorkspaceStatuses'
> & {
  runtimeEnvironments: readonly CatalogEnvironment[]
}

function samePeer(before: CatalogEnvironment, after: CatalogEnvironment): boolean {
  if (before.hostKeyFingerprint && after.hostKeyFingerprint) {
    return (
      before.hostKeyFingerprint === after.hostKeyFingerprint &&
      sameRuntimeHostRegistration(before, after)
    )
  }
  return before.createdAt === after.createdAt && before.pairingRevision === after.pairingRevision
}

// Cache clears and peers without a catalog cannot confirm a deletion.
export function createStatusCatalogObserver(initial: StatusCatalogs) {
  let local: StatusCatalogs['workspaceStatuses'] = []
  type Catalog = {
    peer: CatalogEnvironment
    statuses: StatusCatalogs['hostWorkspaceStatuses'][string]
  }
  // Only the last peer protects columns. Keep earlier snapshots for comparison on return.
  const hosts = new Map<string, Catalog[]>()
  const pendingRemovals = new Set<string>()
  function observe(current: StatusCatalogs) {
    // Startup defaults are not evidence that the saved catalog lost a column.
    if (!current.persistedUIReady) {
      return
    }
    for (const status of local) {
      pendingRemovals.add(status.id)
    }
    local = current.workspaceStatuses
    for (const [host, statuses] of Object.entries(current.hostWorkspaceStatuses)) {
      if (!statuses.length) {
        continue
      }
      const environmentId = pairingEnvironmentId(host)
      const peer = current.runtimeEnvironments.find((env) => env.id === environmentId)
      if (!peer) {
        continue
      }
      const catalogs = hosts.get(host) ?? []
      // A re-pair publishes the new peer before clearing its predecessor's columns.
      if (catalogs[0]?.statuses === statuses && !samePeer(catalogs[0].peer, peer)) {
        continue
      }
      const index = catalogs.findIndex((catalog) => samePeer(catalog.peer, peer))
      const previous = catalogs[index]
      if (previous && previous.statuses !== statuses) {
        for (const status of previous.statuses) {
          pendingRemovals.add(status.id)
        }
      }
      if (previous) {
        catalogs.splice(index, 1)
      }
      catalogs.unshift({ peer, statuses })
      hosts.set(host, catalogs)
    }
    for (const status of local) {
      pendingRemovals.delete(status.id)
    }
    for (const [currentPeer] of hosts.values()) {
      for (const status of currentPeer.statuses) {
        pendingRemovals.delete(status.id)
      }
    }
    if (!pendingRemovals.size || !current.runtimeEnvironmentCatalogHydrated) {
      return
    }
    // A project can span hosts. Wait until every paired host has supplied its own columns.
    for (const peer of current.runtimeEnvironments) {
      const latest = hosts.get(peer.id)?.[0]
      if (!latest || !samePeer(latest.peer, peer)) {
        return
      }
    }
    forgetRemovedStatuses(pendingRemovals)
    pendingRemovals.clear()
  }
  observe(initial)
  return observe
}

function forgetRemovedStatuses(removed: ReadonlySet<string>): void {
  save((next) => {
    for (const [key, ids] of next) {
      for (const id of removed) {
        ids.delete(id)
      }
      if (!ids.size) {
        next.delete(key)
      }
    }
  })
}
