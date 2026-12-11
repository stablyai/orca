import type { SavedBrowserTabsSource } from '../extensions/tabs-and-windows/browser-extension-discarded-tabs'
import { browserSessionRegistry } from './profiles/browser-session-registry'
import type { BrowserSessionRegistryProfileOptions } from './profiles/browser-session-registry'
// Initialize route registries and ownership probes before profile startup.
import { browserRouteSessionRegistry } from '../routing/sessions/browser-route-session-runtime'
import { localSshBrowserPartitionForSession } from '../routing/local-host-partitions/local-ssh-browser-partitions'
import { setBrowserSessionClassifier } from '../../host/electron-app-environment'
import { configureBrowserRoutePartitionBindingsForOrcaProfile } from '../routing/partitions/browser-route-partition-binding-runtime'
import { configureBrowserSitePermissionStore } from '../site-settings/permissions/browser-site-permission-store'
import { configureBrowserSiteDisplayStore } from '../site-settings/display/browser-site-display-store'
import { configureBrowserExtensionProfileDataDirectory } from '../extensions/profile-storage/browser-extension-profile-data-directory'
import { configurePairedRuntimeBrowserClientHostsForOrcaProfile } from '../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { configureBrowserPasswordVaults } from '../../browser-passwords/browser-password-vault-directory'
import { configureBrowserSessionCookieSnapshots } from '../cookies/session-restore/browser-session-cookie-snapshot-file'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { listenForBrowserPasskeyRequests } from '../webauthn/browser-passkey-requests'
import { cancelBrowserWebAuthnAccountRequests } from '../webauthn/browser-webauthn-account-picker'
import { browserManager } from '../guest-lifecycle/manager/browser-manager'
import { listenForBrowserSystemDialogs } from '../guest-lifecycle/prompts/browser-system-dialogs'
import { listenForBrowserGuestPageVisibility } from '../guest-lifecycle/visibility/browser-guest-page-visibility'
import { ensureLocalBrowserWebRtcGuard } from '../network/egress/local-browser-webrtc-policy'

let initialized = false
let profilesRead = false

/** Whether any persisted workspace session has saved browser tabs to restore at startup. */
export function hasSavedBrowserTabs(store: SavedBrowserTabsSource): boolean {
  return store
    .getWorkspaceSessionHostIds()
    .some((hostId) =>
      Object.values(store.getWorkspaceSession(hostId).browserTabsByWorktree ?? {}).some(
        (tabs) => tabs.length > 0
      )
    )
}

export async function initializeDesktopBrowserSubsystems(options: {
  enabled: boolean
  store: SavedBrowserTabsSource
  orcaProfileId: string
  profileDirectory: string
  listLocalSshTargetIds: () => string[]
}): Promise<void> {
  const { initializeBrowserExtensionSupportIfEnabled } =
    await import('../extensions/browser-extension-support')
  const hasSavedTabs = hasSavedBrowserTabs(options.store)
  await initializeBrowserExtensionSupportIfEnabled({
    enabled: options.enabled,
    savedBrowserTabs: options.store,
    deferWhenIdle: !hasSavedTabs
  })
  await initializeBrowserSessionsForApp({
    orcaProfileId: options.orcaProfileId,
    profileDirectory: options.profileDirectory,
    hasSavedBrowserTabs: hasSavedTabs,
    listLocalSshTargetIds: options.listLocalSshTargetIds
  })
}

export async function initializeBrowserSessionsForApp(
  activeProfile?: BrowserSessionRegistryProfileOptions & {
    listLocalSshTargetIds?: () => string[]
    hasSavedBrowserTabs?: boolean
  }
): Promise<void> {
  if (initialized) {
    return
  }
  listenForBrowserPasskeyRequests({
    resolveRendererContext: (guestId) => browserManager.getRendererContextForGuest(guestId),
    onCancelPage: cancelBrowserWebAuthnAccountRequests
  })
  listenForBrowserSystemDialogs()
  listenForBrowserGuestPageVisibility()
  ensureLocalBrowserWebRtcGuard()

  if (activeProfile) {
    browserSessionRegistry.configureForOrcaProfile(activeProfile)
    configureBrowserSitePermissionStore(activeProfile.profileDirectory)
    configureBrowserSiteDisplayStore(activeProfile.profileDirectory)
    configureBrowserExtensionProfileDataDirectory(activeProfile.profileDirectory)
    configureBrowserPasswordVaults(activeProfile.profileDirectory)
    configureBrowserSessionCookieSnapshots(activeProfile.profileDirectory)
    configureBrowserRoutePartitionBindingsForOrcaProfile({
      orcaProfileId: activeProfile.orcaProfileId,
      profileDirectory: activeProfile.profileDirectory
    })
    configurePairedRuntimeBrowserClientHostsForOrcaProfile({
      orcaProfileId: activeProfile.orcaProfileId
    })
    void import('../routing/partitions/browser-route-partition-storage-runtime')
      .then(({ collectOrphanedBrowserRoutePartitionStorage }) =>
        collectOrphanedBrowserRoutePartitionStorage(activeProfile.listLocalSshTargetIds)
      )
      .catch((error) => {
        console.warn('[browser-route-partition] orphan collection failed:', error)
      })
  }

  // Replay cookies before Chromium opens the live DB via session.fromPartition.
  await browserSessionRegistry.applyPendingCookieImport()
  profilesRead = browserSessionRegistry.initializeBrowserSessionsFromPersistedState({
    eagerMaterialize: activeProfile?.hasSavedBrowserTabs !== false
  })
  setBrowserSessionClassifier(
    (candidate) =>
      browserSessionRegistry.profileIdForSession(candidate) !== null ||
      browserRouteSessionRegistry.getPartitionForSession(candidate) !== null ||
      localSshBrowserPartitionForSession(candidate) !== null
  )
  initialized = true
}

/** Whether a partition may be opened: before this, opening one would skip a pending cookie import. */
export function browserSessionsInitialized(): boolean {
  return initialized
}

/** Whether startup read the saved browser profiles; after a failed read a missing profile may not be deleted. */
export function browserSessionProfilesReadAtStartup(): boolean {
  return profilesRead
}

/** Restored tabs must load through their proxy and signed in. Extensions start with each profile's first page. */
export async function whenBrowserSessionsReadyForRestoredTabs(): Promise<void> {
  const profiles = browserSessionRegistry.listMaterializedProfiles()
  if (profiles.length === 0) {
    return
  }
  const [{ restoreBrowserSessionCookies }, { awaitBrowserSessionProxies }] = await Promise.all([
    import('../cookies/session-restore/browser-session-cookie-restore'),
    import('./proxy/browser-session-proxy')
  ])
  // Why bounded: a slow cookie restore never blocks launch. Cookie writes need no proxy.
  const cookiesRestored = withTimeout(restoreBrowserSessionCookies(profiles), 3_000, undefined)
  try {
    // Await proxy writes so first guest navigation cannot race them.
    await awaitBrowserSessionProxies(profiles)
  } catch {
    console.warn('[proxy] Failed to apply network proxy settings to browser sessions')
  }
  await cookiesRestored
}
