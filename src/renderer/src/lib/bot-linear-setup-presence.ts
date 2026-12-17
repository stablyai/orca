import { useSyncExternalStore } from 'react'

let started = false
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function readStarted(): boolean {
  return started
}

/** The setup record calls this once it holds a setup, so its mount loads to render it. */
export function noteLinearSetupStarted(): void {
  if (started) {
    return
  }
  started = true
  listeners.forEach((listener) => listener())
}

/** The Linear setup mount and its record load only once a setup is opened. */
export function useLinearSetupMountWanted(): boolean {
  return useSyncExternalStore(subscribe, readStarted)
}
