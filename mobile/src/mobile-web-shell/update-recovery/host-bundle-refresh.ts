import { useEffect, useLayoutEffect, useRef } from 'react'

// Hosts where the user explicitly tapped Reconnect: check the host's manifest before opening cached bytes.
const pendingHosts = new Set<string>()
const listeners = new Map<() => void, string>()

export function requestHostBundleRefresh(hostId: string): void {
  pendingHosts.add(hostId)
  listeners.forEach((registeredHostId, listener) => {
    if (registeredHostId === hostId) {
      listener()
    }
  })
}

export function isHostBundleRefreshPending(hostId: string): boolean {
  return pendingHosts.has(hostId)
}

export function clearHostBundleRefresh(hostId: string): void {
  pendingHosts.delete(hostId)
}

export function onHostBundleRefresh(hostId: string, listener: () => void): () => void {
  listeners.set(listener, hostId)
  return () => {
    listeners.delete(listener)
  }
}

export function useHostBundleRefresh(hostId: string, onRefresh: () => void): void {
  const onRefreshRef = useRef(onRefresh)
  useLayoutEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])
  useEffect(() => onHostBundleRefresh(hostId, () => onRefreshRef.current()), [hostId])
}
