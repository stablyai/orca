// Session-only open state for the Terminal Swarm Board sheet, keyed by terminal paneKey.

import { useCallback, useSyncExternalStore } from 'react'

const openPaneKeys = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function publish(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function openTerminalSwarmBoard(paneKey: string): void {
  if (openPaneKeys.has(paneKey)) {
    return
  }
  openPaneKeys.add(paneKey)
  publish()
}

export function closeTerminalSwarmBoard(paneKey: string): void {
  if (!openPaneKeys.delete(paneKey)) {
    return
  }
  publish()
}

export function toggleTerminalSwarmBoard(paneKey: string): void {
  if (openPaneKeys.has(paneKey)) {
    openPaneKeys.delete(paneKey)
  } else {
    openPaneKeys.add(paneKey)
  }
  publish()
}

export function useTerminalSwarmBoardOpen(paneKey: string | null): boolean {
  const read = useCallback(() => (paneKey !== null ? openPaneKeys.has(paneKey) : false), [paneKey])
  return useSyncExternalStore(subscribe, read, read)
}
