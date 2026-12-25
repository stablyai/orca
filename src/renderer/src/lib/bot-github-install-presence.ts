import { useState, useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../shared/collections/listener-set'

/** Where a GitHub install wait still pending is kept across restarts. */
export const GITHUB_INSTALL_STORAGE_KEY = 'orca.bots.githubInstall.v1'

let started = false
const listeners = createListenerSet()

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
  listeners.notify()
}

/** The install mount and its record load only for a setup in progress or a saved wait. */
export function useGitHubInstallMountWanted(): boolean {
  const live = useSyncExternalStore(listeners.subscribe, readStarted)
  const [saved] = useState(hasSavedWait)
  return live || saved
}
