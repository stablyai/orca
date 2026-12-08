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

let inFlight = false

/** Re-reads the registry; a failed or empty read keeps the last good answer. */
export function refreshWslBridgeDistroRegistry(): void {
  const api = window.api.runtimeEnvironments?.wslHosts
  // Focus can fire again before a read returns; one read answers both.
  if (!api || inFlight) {
    return
  }
  inFlight = true
  void api
    .listDistros()
    // A failed read is no answer: the last good one stays, so a WSL 1 card doesn't flip.
    .catch(() => null)
    .then((distros) => {
      const { registry } = useWslBridgeDistroRegistry.getState()
      useWslBridgeDistroRegistry.setState({
        registry: nextWslBridgeDistroRegistry(registry, distros)
      })
    })
    .finally(() => {
      inFlight = false
    })
}

/** Reads once while bridge projects exist; `onFocus` re-reads on window focus (a WSL 1 card waits on a conversion). */
export function useWslBridgeDistroRegistryRefresh(enabled: boolean, onFocus: boolean): void {
  useEffect(() => {
    if (enabled) {
      refreshWslBridgeDistroRegistry()
    }
  }, [enabled])
  useEffect(() => {
    if (!enabled || !onFocus) {
      return
    }
    window.addEventListener('focus', refreshWslBridgeDistroRegistry)
    return () => window.removeEventListener('focus', refreshWslBridgeDistroRegistry)
  }, [enabled, onFocus])
}
