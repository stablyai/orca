/**
 * Reads the moved projects from main. While that read fails the window cannot tell their kept chats
 * from leftovers, so startup draws none of them; a later read that works brings them back.
 */
import { sameWslMovedProjects, type WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import { isWebClientLocation } from '../../app-shell/platform/web-client-location'
import type { AppStoreGet, AppStoreSet } from '../types'

// Startup waits for the read, so its own tries are quick; the rest run once the window is up.
const QUICK_RETRY_DELAYS_MS = [250, 1_000]
const LATER_RETRY_DELAY_MS = 5_000

/** Set from a failed read until a later one has shown the kept chats; ends the timer and focus listener. */
let stopRetrying: (() => void) | null = null

export async function fetchWslMovedProjects(
  set: AppStoreSet,
  get: AppStoreGet,
  options?: { beforeSessionRead?: boolean }
): Promise<void> {
  const list = window.api?.repos?.listWslMoved
  if (typeof list !== 'function') {
    return
  }
  try {
    const projects = await readWithQuickRetries(list)
    // Startup reads the session after this call, so waiting for hydration here would never end.
    if (!stopRetrying || options?.beforeSessionRead) {
      publish(projects, set, get)
      stopRetrying?.()
      stopRetrying = null
      return
    }
    const { startupSessionHydrated, showKeptWslMovedChats } =
      await import('./wsl-moved-kept-chats-restore')
    // Startup read the session without this list, so it must not hydrate that read with it.
    await startupSessionHydrated()
    // Startup may have read a newer list while this one waited.
    publish(await readWithQuickRetries(list), set, get)
    await showKeptWslMovedChats(get)
    stopRetrying?.()
    stopRetrying = null
  } catch (error) {
    console.warn('[wsl-move] Could not list moved projects or show their chats:', error)
    stopRetrying ??= retryLater(() => void get().fetchWslMovedProjects())
  }
}

function publish(projects: WslMovedProject[], set: AppStoreSet, get: AppStoreGet): void {
  set((state) =>
    sameWslMovedProjects(state.wslMovedProjects, projects) ? state : { wslMovedProjects: projects }
  )
  // Desktop only: a web client's list is always empty, and its prune would drop the desktop's keys.
  if (!isWebClientLocation()) {
    get().retainHiddenWslMovedProjects(projects)
  }
}

async function readWithQuickRetries(
  list: () => Promise<WslMovedProject[]>
): Promise<WslMovedProject[]> {
  for (const delay of QUICK_RETRY_DELAYS_MS) {
    try {
      return await list()
    } catch {
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  return list()
}

/** One more try soon, then one at each focus of the window. */
function retryLater(retry: () => void): () => void {
  const timer = setTimeout(retry, LATER_RETRY_DELAY_MS)
  window.addEventListener('focus', retry)
  return () => {
    clearTimeout(timer)
    window.removeEventListener('focus', retry)
  }
}
