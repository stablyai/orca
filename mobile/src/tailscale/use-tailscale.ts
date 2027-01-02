import { useSyncExternalStore } from 'react'
import { hasTailscale, readTailscale, subscribeTailscale } from './tailscale'

export function useTailscale() {
  return useSyncExternalStore(subscribeTailscale, readTailscale, readTailscale)
}

export function useTailscaleState() {
  const { state } = useTailscale()
  return hasTailscale() ? state : undefined
}
