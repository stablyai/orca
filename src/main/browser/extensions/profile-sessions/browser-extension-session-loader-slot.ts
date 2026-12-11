import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'

type ExtensionSessionLoaderReads = {
  getSessionForProfile: (profileId: string) => Electron.Session | null
  getLoadingPhase: (profileId: string) => object | null
  whenLoaded: (profileId: string) => Promise<void>
  whenUnloaded: (profileId: string) => Promise<void>
}

let reads: ExtensionSessionLoaderReads | null = null

export function registerBrowserExtensionSessionLoaderReads(
  next: ExtensionSessionLoaderReads
): void {
  reads = next
}

export function getLoadedBrowserExtensionSessionForProfile(
  profileId: string
): Electron.Session | null {
  return reads?.getSessionForProfile(profileId) ?? null
}

export function getLoadedBrowserExtensionProfileLoadingPhase(profileId: string): object | null {
  return reads?.getLoadingPhase(profileId) ?? null
}

export function whenLoadedBrowserExtensionProfileLoaded(profileId: string): Promise<void> {
  return reads?.whenLoaded(profileId) ?? Promise.resolve()
}

export function whenLoadedBrowserExtensionProfileUnloaded(profileId: string): Promise<void> {
  return reads?.whenUnloaded(profileId) ?? Promise.resolve()
}

export function attachBrowserExtensionsLazily(
  profile: BrowserSessionProfile,
  enabledIds: string[]
): void {
  if (getLoadedBrowserExtensionSessionForProfile(profile.id)) {
    return
  }
  void import('./browser-extension-session-loader').then(
    ({ attachBrowserExtensionsToProfileSession, getBrowserExtensionSessionForProfile }) => {
      if (!getBrowserExtensionSessionForProfile(profile.id)) {
        attachBrowserExtensionsToProfileSession(profile, enabledIds)
      }
    }
  )
}
