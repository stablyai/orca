import { useState, useSyncExternalStore } from 'react'

/** Where a GitHub install wait still pending is kept across restarts. */
export const GITHUB_INSTALL_STORAGE_KEY = 'topo.bots.githubInstall.v1'

let started = false
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function readStarted(): boolean {
  return started
}

function hasSavedWait(): boolean {
  try {
    return localStorage.getItem(GITHUB_INSTALL_STORAGE_KEY) !== null
  } catch {
    return false
  }
}

/** The install record calls this once it holds a setup, so its mount loads to render it. */
export function noteGitHubInstallStarted(): void {
  if (started) {
    return
  }
  started = true
  listeners.forEach((listener) => listener())
}

/** The install mount and its record load only for a setup in progress or a saved wait. */
export function useGitHubInstallMountWanted(): boolean {
  const live = useSyncExternalStore(subscribe, readStarted)
  const [saved] = useState(hasSavedWait)
  return live || saved
}
