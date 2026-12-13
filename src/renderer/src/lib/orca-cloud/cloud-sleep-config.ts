// When an Orca Cloud workspace goes to sleep, from the control plane's GET /v1/config. The same control
// plane enforces these numbers, so launch surfaces can say them without hardcoding: idleSleepMinutes with
// Orca open, detachedIdleSleepMinutes once nothing is connected (null where the control plane doesn't).
import { useSyncExternalStore } from 'react'
import { cloudWorkspaceApi } from './orca-cloud-workspace-store'

export type CloudSleepMinutes = { idle: number; detached: number | null }

let minutes: CloudSleepMinutes | null = null
let request: Promise<void> | null = null
const listeners = new Set<() => void>()

function load(): void {
  const api = cloudWorkspaceApi()
  if (request || !api) {
    return
  }
  request = api
    .getConfig()
    .then((config) => {
      if (config?.idleSleepMinutes) {
        minutes = { idle: config.idleSleepMinutes, detached: config.detachedIdleSleepMinutes ?? null }
        listeners.forEach((listener) => listener())
      } else {
        // Offline: ask again the next time a launch surface renders.
        request = null
      }
    })
    .catch(() => {
      request = null
    })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  load()
  return () => listeners.delete(listener)
}

/** Null until the control plane answers; callers then say nothing about sleep rather than guess. */
export function useCloudSleepMinutes(): CloudSleepMinutes | null {
  return useSyncExternalStore(subscribe, () => minutes)
}

/** Tests and fixtures: seed or clear the cached minutes. */
export function setCloudSleepMinutesForTest(value: CloudSleepMinutes | null): void {
  minutes = value
  request = value === null ? null : Promise.resolve()
  listeners.forEach((listener) => listener())
}
