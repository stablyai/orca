import { browserSessionRegistry } from './profiles/browser-session-registry'
import type { BrowserSessionRegistryProfileOptions } from './profiles/browser-session-registry'
import type { SavedBrowserTabsSource } from '../extensions/tabs-and-windows/browser-extension-discarded-tabs'
import type { BrowserPage } from '../../../shared/browser/workspaces/browser-workspace-types'
import { isLocalExecutionHost } from '../../../shared/execution-host/execution-host'
// Initialize route registries and ownership probes before profile startup.
import { browserRouteSessionRegistry } from '../routing/sessions/browser-route-session-runtime'
import { localSshBrowserPartitionForSession } from '../routing/local-host-partitions/local-ssh-browser-partitions'
import { setBrowserSessionClassifier } from '../../host/electron-app-environment'
import { pendingRoutePartitionCleanup } from '../routing/partitions/browser-route-partition-blocked-cleanup'
import { configureBrowserRoutePartitionBindingsForOrcaProfile } from '../routing/partitions/browser-route-partition-binding-runtime'
import { configureBrowserSitePermissionStore } from '../site-settings/permissions/browser-site-permission-store'
import { configureBrowserSiteDisplayStore } from '../site-settings/display/browser-site-display-store'
import { configureBrowserExtensionProfileDataDirectory } from '../extensions/profile-storage/browser-extension-profile-data-directory'
import { configurePairedRuntimeBrowserClientHostsForOrcaProfile } from '../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { configureBrowserPasswordVaults } from '../../browser-passwords/browser-password-vault-directory'
import { configureBrowserSessionCookieSnapshots } from '../cookies/session-restore/browser-session-cookie-snapshot-file'
import { configureBrowserSignInImportMemory } from '../cookies/sign-in-import/browser-sign-in-import-memory'
import { listenForBrowserPasskeyRequests } from '../webauthn/browser-passkey-requests'
import { cancelBrowserWebAuthnAccountRequests } from '../webauthn/browser-webauthn-account-picker'
import { browserManager } from '../guest-lifecycle/manager/browser-manager'
import { listenForBrowserSystemDialogs } from '../guest-lifecycle/prompts/browser-system-dialogs'
import { listenForBrowserGuestPageVisibility } from '../guest-lifecycle/visibility/browser-guest-page-visibility'
import { ensureLocalBrowserWebRtcGuard } from '../network/egress/local-browser-webrtc-policy'

let initialized = false
let profilesRead = false

export async function initializeBrowserSessionsForApp(
  activeProfile?: BrowserSessionRegistryProfileOptions & {
    listLocalSshTargetIds?: () => string[]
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

  const configuredMeta = activeProfile
    ? browserSessionRegistry.configureForOrcaProfile(activeProfile)
    : undefined
  if (activeProfile) {
    configureBrowserSitePermissionStore(activeProfile.profileDirectory)
    configureBrowserSiteDisplayStore(activeProfile.profileDirectory)
    configureBrowserExtensionProfileDataDirectory(activeProfile.profileDirectory)
    configureBrowserPasswordVaults(activeProfile.profileDirectory)
    configureBrowserSessionCookieSnapshots(activeProfile.profileDirectory)
    configureBrowserSignInImportMemory(activeProfile.profileDirectory)
    configureBrowserRoutePartitionBindingsForOrcaProfile({
      orcaProfileId: activeProfile.orcaProfileId,
      profileDirectory: activeProfile.profileDirectory
    })
    configurePairedRuntimeBrowserClientHostsForOrcaProfile({
      orcaProfileId: activeProfile.orcaProfileId
    })
    const pending = await pendingRoutePartitionCleanup().catch((error) => {
      console.warn('[browser-route-partition] cleanup markers unreadable, routes disabled:', error)
      return null
    })
    if (pending) {
      void import('../routing/partitions/browser-route-partition-storage-runtime')
        .then(({ collectOrphanedBrowserRoutePartitionStorage }) =>
          collectOrphanedBrowserRoutePartitionStorage(pending, activeProfile.listLocalSshTargetIds)
        )
        .catch((error) => {
          console.warn('[browser-route-partition] orphan collection failed:', error)
        })
    }
  }

  // Replay cookies before Chromium opens the live DB via session.fromPartition.
  await browserSessionRegistry.applyPendingCookieImport(configuredMeta)
  profilesRead = browserSessionRegistry.initializeBrowserSessionsFromPersistedState()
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

function isRestoredLocalProfilePage(page: BrowserPage): boolean {
  return (
    !page.docLocation &&
    !page.browserRuntimeEnvironmentId &&
    !page.remoteBrowserPageId &&
    !page.remoteBrowserPageClientHosted &&
    !page.remoteBrowserPagePlacedHere
  )
}

function restoredLocalProfilePartitions(
  savedBrowserTabs: Pick<
    SavedBrowserTabsSource,
    'getWorkspaceSessionHostIds' | 'getWorkspaceSession'
  >
): Set<string> {
  const partitions = new Set<string>()
  for (const hostId of savedBrowserTabs.getWorkspaceSessionHostIds()) {
    if (!isLocalExecutionHost(hostId)) {
      continue
    }
    const state = savedBrowserTabs.getWorkspaceSession(hostId)
    for (const tabs of Object.values(state.browserTabsByWorktree ?? {})) {
      for (const tab of tabs) {
        if (tab.clientHost) {
          continue
        }
        const pages = state.browserPagesByWorkspace?.[tab.id] ?? []
        const needsLocalBrowserSession =
          pages.length === 0
            ? !tab.docLocation
            : pages.some((page) => isRestoredLocalProfilePage(page))
        if (!needsLocalBrowserSession) {
          continue
        }
        const partition = tab.sessionPartition
          ? browserSessionRegistry.profileIdForPartition(tab.sessionPartition) !== null
            ? tab.sessionPartition
            : null
          : browserSessionRegistry.resolveKnownPartition(tab.sessionProfileId)
        if (partition && browserSessionRegistry.profileIdForPartition(partition) !== null) {
          partitions.add(partition)
        }
      }
    }
  }
  return partitions
}

/** Restored tabs must load through their proxy and signed in. Unused profiles stay deferred until first use. */
export async function whenBrowserSessionsReadyForRestoredTabs(
  savedBrowserTabs?: Pick<
    SavedBrowserTabsSource,
    'getWorkspaceSessionHostIds' | 'getWorkspaceSession'
  >
): Promise<void> {
  const partitions = savedBrowserTabs
    ? [...restoredLocalProfilePartitions(savedBrowserTabs)]
    : browserSessionRegistry.listProfiles().map((profile) => profile.partition)
  if (partitions.length === 0) {
    return
  }
  await Promise.all(
    partitions.map((partition) =>
      browserSessionRegistry.ensureSessionInitialized(partition).catch((error: unknown) => {
        console.warn(
          '[browser-session] Failed to initialize restored browser partition',
          partition,
          error
        )
      })
    )
  )
}
