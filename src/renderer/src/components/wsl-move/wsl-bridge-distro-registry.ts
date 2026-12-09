/**
 * The window's last answer to "which WSL distros are registered, and which are WSL 1", for the
 * bridge cards. Main serves it from one reg.exe read shared by every window for a minute (never
 * wsl.exe), so a focus re-read is usually free and nothing ever boots a distro.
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

let inFlight: Promise<void> | null = null
/** The latest request; an older, slower read must not overwrite a newer answer. */
let latestRequest = 0

/**
 * Re-reads the registry, joining a read already under way; `fresh` (the user's Check again) skips
 * main's shared minute. A failed or empty read keeps the last good answer.
 */
export function refreshWslBridgeDistroRegistry({
  fresh = false
}: { fresh?: boolean } = {}): Promise<void> {
  const read = window.api.wslMove?.distroRegistrations
  if (!read) {
    return Promise.resolve()
  }
  if (inFlight && !fresh) {
    return inFlight
  }
  const request = ++latestRequest
  const current: Promise<void> = read({ fresh })
    // A failed read is no answer: the last good one stays, so a card doesn't flip.
    .catch(() => null)
    .then((distros) => {
      // A Check again started after this read owns the answer now.
      if (request !== latestRequest) {
        return
      }
      const { registry } = useWslBridgeDistroRegistry.getState()
      const next = nextWslBridgeDistroRegistry(registry, distros)
      if (next !== registry) {
        useWslBridgeDistroRegistry.setState({ registry: next })
      }
    })
    .finally(() => {
      if (inFlight === current) {
        inFlight = null
      }
    })
  inFlight = current
  return current
}

/**
 * Reads once while bridge projects exist, and again on window focus while a card could show
 * (`wslBridgeCardsRereadOnFocus`): a distro unregistered or re-registered outside Orca must update
 * the cards without a restart, but a dismissed or answered card costs no IPC per app switch.
 */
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
    const onWindowFocus = (): void => void refreshWslBridgeDistroRegistry()
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [enabled, onFocus])
}
