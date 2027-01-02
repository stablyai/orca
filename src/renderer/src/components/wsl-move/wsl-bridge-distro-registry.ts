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
} from './sidebar-prompts/wsl-bridge-removal-notice-eligibility'

/** `checked`: a read settled, so a null registry means it couldn't be read, not that it is pending. */
export const useWslBridgeDistroRegistry = create<{
  registry: WslBridgeDistroRegistry
  checked: boolean
}>(() => ({ registry: null, checked: false }))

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
    useWslBridgeDistroRegistry.setState({ checked: true })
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
      const { registry, checked } = useWslBridgeDistroRegistry.getState()
      const next = nextWslBridgeDistroRegistry(registry, distros)
      if (next !== registry || !checked) {
        useWslBridgeDistroRegistry.setState({ registry: next, checked: true })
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

/** Reads once with bridge projects, then on focus only while a card could show (wslBridgeCardsRereadOnFocus). */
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
    // The registry may have changed while no card could show; at mount this joins the read above.
    void refreshWslBridgeDistroRegistry()
    const onWindowFocus = (): void => void refreshWslBridgeDistroRegistry()
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [enabled, onFocus])
}

let watchers = 0
const reread = (): void => void refreshWslBridgeDistroRegistry()

/** Reads once and on window focus while any offline mark or strip is on screen, shared by all of them. */
export function useWslBridgeDistroRegistryWatch(): void {
  useEffect(() => {
    watchers += 1
    if (watchers === 1) {
      reread()
      window.addEventListener('focus', reread)
    }
    return () => {
      watchers -= 1
      if (watchers === 0) {
        window.removeEventListener('focus', reread)
      }
    }
  }, [])
}
