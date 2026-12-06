import { useSyncExternalStore } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WakaTimeStatusSnapshot } from '../../../../shared/wakatime/wakatime-types'
import { getWakaTimeHostKey, getWakaTimeStatusForHost } from './wakatime-host-client'

type Listener = () => void

export type WakaTimeHostStatusEntry = {
  status: 'loading' | 'ready' | 'unsupported' | 'unavailable'
  snapshot: WakaTimeStatusSnapshot | null
}

const DEFAULT_LOADING_ENTRY: WakaTimeHostStatusEntry = {
  status: 'loading',
  snapshot: null
}

let hostEntries = new Map<string, WakaTimeHostStatusEntry>()
let localInitialized = false
const listeners = new Set<Listener>()
const ownershipListeners = new Set<Listener>()

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

function emitOwnershipChange(): void {
  for (const listener of ownershipListeners) {
    listener()
  }
}

function isHostOwner(entry: WakaTimeHostStatusEntry | undefined): boolean {
  return (
    entry?.status === 'ready' &&
    entry.snapshot?.enabled === true &&
    entry.snapshot?.hasApiKey === true
  )
}

function replaceHostEntry(hostKey: string, next: WakaTimeHostStatusEntry): void {
  const prev = hostEntries.get(hostKey)
  const prevOwned = hostKey !== 'local' && isHostOwner(prev)
  const nextOwned = hostKey !== 'local' && isHostOwner(next)
  const updated = new Map(hostEntries)
  updated.set(hostKey, next)
  hostEntries = updated
  emitChange()
  if (prevOwned !== nextOwned) {
    emitOwnershipChange()
  }
}

export function setWakaTimeHostStatusSnapshot(
  target: RuntimeClientTarget,
  snapshot: WakaTimeStatusSnapshot | null
): void {
  const hostKey = getWakaTimeHostKey(target)
  replaceHostEntry(hostKey, {
    status: snapshot ? 'ready' : 'unavailable',
    snapshot
  })
}

export function setWakaTimeHostStatusState(
  environmentId: string,
  entry: WakaTimeHostStatusEntry
): void {
  replaceHostEntry(environmentId, entry)
}

export function removeWakaTimeHostStatus(environmentId: string): void {
  if (!hostEntries.has(environmentId)) {
    return
  }
  const prevOwned = isHostOwner(hostEntries.get(environmentId))
  const updated = new Map(hostEntries)
  updated.delete(environmentId)
  hostEntries = updated
  emitChange()
  if (prevOwned) {
    emitOwnershipChange()
  }
}

export function setWakaTimeStatusSnapshot(next: WakaTimeStatusSnapshot | null): void {
  setWakaTimeHostStatusSnapshot({ kind: 'local' }, next)
}

export function getWakaTimeHostStatusEntry(target: RuntimeClientTarget): WakaTimeHostStatusEntry {
  return hostEntries.get(getWakaTimeHostKey(target)) ?? DEFAULT_LOADING_ENTRY
}

/** True when a remote host has WakaTime configured and should own heartbeats for its workspaces. */
export function doesRemoteHostOwnWakaTime(environmentId: string): boolean {
  return isHostOwner(hostEntries.get(environmentId))
}

export function getRemoteOwnedWakaTimeHostIds(): string[] {
  const owned: string[] = []
  for (const [hostKey, entry] of hostEntries.entries()) {
    if (hostKey !== 'local' && isHostOwner(entry)) {
      owned.push(hostKey)
    }
  }
  return owned
}

export function subscribeWakaTimeHostOwnership(listener: Listener): () => void {
  ownershipListeners.add(listener)
  return () => {
    ownershipListeners.delete(listener)
  }
}

function ensureLocalSubscribed(): void {
  if (localInitialized) {
    return
  }
  localInitialized = true
  const api = window.api.wakatime
  if (api) {
    api.onStatusChanged((snapshot) => {
      setWakaTimeStatusSnapshot(snapshot)
    })
  }
  void getWakaTimeStatusForHost({ kind: 'local' })
    .then((snapshot) => {
      if (snapshot) {
        setWakaTimeStatusSnapshot(snapshot)
      }
    })
    .catch(() => {})
}

function subscribe(listener: Listener): () => void {
  ensureLocalSubscribed()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getAllEntriesSnapshot(): ReadonlyMap<string, WakaTimeHostStatusEntry> {
  return hostEntries
}

export function useAllWakaTimeHostStatuses(): ReadonlyMap<string, WakaTimeHostStatusEntry> {
  return useSyncExternalStore(subscribe, getAllEntriesSnapshot, getAllEntriesSnapshot)
}

export function useWakaTimeHostStatusEntry(target: RuntimeClientTarget): WakaTimeHostStatusEntry {
  const entries = useAllWakaTimeHostStatuses()
  return entries.get(getWakaTimeHostKey(target)) ?? DEFAULT_LOADING_ENTRY
}

export function useWakaTimeStatusForTarget(
  target: RuntimeClientTarget
): WakaTimeStatusSnapshot | null {
  return useWakaTimeHostStatusEntry(target).snapshot
}

export function useWakaTimeStatus(): WakaTimeStatusSnapshot | null {
  return useWakaTimeStatusForTarget({ kind: 'local' })
}
