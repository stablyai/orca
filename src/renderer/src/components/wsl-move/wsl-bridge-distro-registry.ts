/**
 * The window's last read of registered WSL distros and their versions, for the bridge cards. Read
 * through `listDistros` (the registry plus `wsl -l --running`), which never boots a distro.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import {
  nextWslBridgeDistroRegistry,
  type WslBridgeDistroRegistry
} from './wsl-bridge-removal-notice-eligibility'

export const useWslBridgeDistroRegistry = create<{ registry: WslBridgeDistroRegistry }>(() => ({
  registry: null
}))

/** Focus re-reads at most this often: each read runs reg.exe and `wsl -l --running`. */
export const WSL_BRIDGE_REGISTRY_FOCUS_MIN_MS = 15_000

let inFlight: Promise<void> | null = null
let lastReadAt = Number.NEGATIVE_INFINITY

/** Re-reads the registry, joining a read already under way; a failed or empty read keeps the last good answer. */
export function refreshWslBridgeDistroRegistry(): Promise<void> {
  const api = window.api.runtimeEnvironments?.wslHosts
  if (!api) {
    return Promise.resolve()
  }
  if (inFlight) {
    return inFlight
  }
  lastReadAt = Date.now()
  inFlight = api
    .listDistros()
    // A failed read is no answer: the last good one stays, so a card doesn't flip.
    .catch(() => null)
    .then((distros) => {
      const { registry } = useWslBridgeDistroRegistry.getState()
      useWslBridgeDistroRegistry.setState({
        registry: nextWslBridgeDistroRegistry(registry, distros)
      })
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/** Focus re-read, at most once per WSL_BRIDGE_REGISTRY_FOCUS_MIN_MS. */
export function refreshWslBridgeDistroRegistryOnFocus(now: number = Date.now()): void {
  if (now - lastReadAt >= WSL_BRIDGE_REGISTRY_FOCUS_MIN_MS) {
    void refreshWslBridgeDistroRegistry()
  }
}

/** Reads once while bridge projects exist; `onFocus` re-reads on window focus while a card shows. */
export function useWslBridgeDistroRegistryRefresh(enabled: boolean, onFocus: boolean): void {
  useEffect(() => {
    if (enabled) {
      void refreshWslBridgeDistroRegistry()
    }
  }, [enabled])
  useEffect(() => {
    if (!enabled || !onFocus) {
      return
    }
    // A distro unregistered while a card shows must drop its card without a restart.
    const onWindowFocus = (): void => refreshWslBridgeDistroRegistryOnFocus()
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [enabled, onFocus])
}
