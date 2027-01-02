import { useMemo, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import type { AppState } from '@/store/types'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  sameRuntimeHostRegistration,
  type CatalogEnvironment
} from '@/store/slices/runtime-status/runtime-environment-peer-replacement'

const KEY = 'orca.sidebar.hiddenStatusesByProject'
const PENDING = '$pendingRemovals'
type Preferences = ReadonlyMap<string, ReadonlySet<string>>
const listeners = createListenerSet()

type StatusSets = Map<string, Set<string>>

function parseSavedFilters(raw: string | null) {
  const projects: StatusSets = new Map()
  const pending: StatusSets = new Map()
  try {
    const saved: unknown = JSON.parse(raw ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return { projects, pending }
    }
    for (const [key, value] of Object.entries(saved)) {
      if (key === PENDING) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          for (const [id, peers] of Object.entries(value)) {
            if (Array.isArray(peers) && peers.every((peer) => typeof peer === 'string')) {
              pending.set(id, new Set(peers))
            }
          }
        }
        continue
      }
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
  return { projects, pending }
}

export function parseProjectStatusPreferences(raw: string | null): StatusSets {
  return parseSavedFilters(raw).projects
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

function serializeSets(sets: StatusSets) {
  return Object.fromEntries(Array.from(sets, ([key, ids]) => [key, [...ids]]))
}

function save(change: (next: StatusSets, pending: StatusSets) => void | boolean): boolean {
  try {
    // Another window may have changed a different project since the menu opened.
    const previous = localStorage.getItem(KEY)
    const { projects: next, pending } = parseSavedFilters(previous)
    if (change(next, pending) === false) {
      return true
    }
    const data: Record<string, unknown> = serializeSets(next)
    if (pending.size) {
      const hidden = new Set([...next.values()].flatMap((ids) => [...ids]))
      for (const id of pending.keys()) {
        if (!hidden.has(id)) {
          pending.delete(id)
        }
      }
      if (pending.size) {
        data[PENDING] = serializeSets(pending)
      }
    }
    const saved = next.size ? JSON.stringify(data) : null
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
  function observe(current: StatusCatalogs) {
    // Startup defaults are not evidence that the saved catalog lost a column.
    if (!current.persistedUIReady) {
      return
    }
    const removed = new Set(local.map((status) => status.id))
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
          removed.add(status.id)
        }
      }
      if (previous) {
        catalogs.splice(index, 1)
      }
      catalogs.unshift({ peer, statuses })
      hosts.set(host, catalogs)
    }
    const active = new Set(local.map((status) => status.id))
    for (const [currentPeer] of hosts.values()) {
      for (const status of currentPeer.statuses) {
        active.add(status.id)
      }
    }
    for (const id of active) {
      removed.delete(id)
    }
    const waiting = new Set<string>()
    const confirmed = new Set<string>()
    for (const peer of current.runtimeEnvironments) {
      const latest = hosts.get(peer.id)?.[0]
      const revision = JSON.stringify([peer.id, peer.createdAt, peer.pairingRevision])
      const key = peer.hostKeyFingerprint
        ? JSON.stringify([peer.id, peer.hostKeyFingerprint])
        : revision
      if (latest && samePeer(latest.peer, peer)) {
        confirmed.add(key)
        // A managed host may acquire its fingerprint after the initial catalog read.
        confirmed.add(revision)
      } else {
        waiting.add(key)
      }
    }
    reconcileRemovals(
      removed,
      active,
      waiting,
      confirmed,
      current.runtimeEnvironmentCatalogHydrated
    )
  }
  observe(initial)
  return observe
}

function reconcileRemovals(
  removed: Set<string>,
  active: Set<string>,
  waiting: Set<string>,
  confirmed: Set<string>,
  hydrated: boolean
): void {
  save((projects, pending) => {
    if (!removed.size && !pending.size) {
      return false
    }
    for (const id of removed) {
      if (!pending.has(id)) {
        pending.set(id, new Set())
      }
    }
    for (const [id, required] of pending) {
      if (active.has(id)) {
        pending.delete(id)
        continue
      }
      // A replacement or missing peer cannot confirm the previous peer's columns.
      for (const key of confirmed) {
        required.delete(key)
      }
      for (const key of waiting) {
        required.add(key)
      }
      if (!hydrated || required.size) {
        continue
      }
      pending.delete(id)
      for (const [key, ids] of projects) {
        if (ids.delete(id) && !ids.size) {
          projects.delete(key)
        }
      }
    }
    return true
  })
}
