import { useSyncExternalStore } from 'react'
import type { WakaTimeStatusSnapshot } from '../../../../shared/wakatime/wakatime-types'

type Listener = () => void

let currentSnapshot: WakaTimeStatusSnapshot | null = null
let initialized = false
const listeners = new Set<Listener>()

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function setWakaTimeStatusSnapshot(next: WakaTimeStatusSnapshot | null): void {
  currentSnapshot = next
  emitChange()
}

function ensureSubscribed(): void {
  if (initialized) {
    return
  }
  initialized = true
  const api = window.api.wakatime
  if (!api) {
    return
  }
  api.onStatusChanged((snapshot) => {
    setWakaTimeStatusSnapshot(snapshot)
  })
  void api.getStatus().then((snapshot) => {
    if (snapshot) {
      setWakaTimeStatusSnapshot(snapshot)
    }
  })
}

function subscribe(listener: Listener): () => void {
  ensureSubscribed()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): WakaTimeStatusSnapshot | null {
  return currentSnapshot
}

export function useWakaTimeStatus(): WakaTimeStatusSnapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
