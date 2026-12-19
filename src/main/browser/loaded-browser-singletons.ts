import type { BrowserSessionProfile } from '../../shared/browser/workspaces/browser-workspace-types'

type LoadedBrowserManager = { getGuestWebContentsId(browserPageId: string): number | null }
type LoadedBrowserSessionRegistry = {
  getProfile(profileId: string): BrowserSessionProfile | null
  listMaterializedProfiles(): BrowserSessionProfile[]
}

// Why: startup hosts read these without loading the browser graph; before it initializes there are no guests or saved profiles.
let manager: LoadedBrowserManager | null = null
let registry: LoadedBrowserSessionRegistry | null = null

export function setLoadedBrowserManager(loaded: LoadedBrowserManager): void {
  manager = loaded
}

export function getLoadedBrowserManager(): LoadedBrowserManager | null {
  return manager
}

export function setLoadedBrowserSessionRegistry(loaded: LoadedBrowserSessionRegistry): void {
  registry = loaded
}

export function getLoadedBrowserSessionRegistry(): LoadedBrowserSessionRegistry | null {
  return registry
}

/** Exits that skip will-quit can occur while restored tabs are still loading. */
export async function flushStartedBrowserSessionCookiesBeforeExit(
  deadlineMs?: number
): Promise<void> {
  if (!registry) {
    return
  }
  const { flushBrowserSessionCookiesBeforeExit } =
    await import('./cookies/session-restore/browser-session-cookie-save-now')
  await flushBrowserSessionCookiesBeforeExit(deadlineMs)
}
