import { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { setBrowserSessionRedirectUnspecifiedToLoopback } from '../../sessions/requests/browser-session-request-gate'
import { installBrowserRoutePartitionPolicies } from './browser-session-route-policies'
import { validateBrowserRouteProfile } from './browser-route-profile-validation'
import { session, webContents } from 'electron'
import { setBrowserClientRouteWebContentsProbe } from '../../client-hosts/file-transfers/browser-client-download-routing'
import type { BrowserRoutePartitionBindingStore } from '../partitions/browser-route-partition-binding-store'
import { currentBrowserRoutePartitionBindingStore } from '../partitions/browser-route-partition-binding-runtime'
import { releaseEvictedBrowserRoutePartitionStorage } from '../partitions/browser-route-partition-storage-dependencies'
import { isBrowserRouteGuestPopup } from '../guest-authority/browser-route-guest-popup-ownership'
import { getLoadedBrowserManager } from '../../guest-lifecycle/manager/browser-manager-slot'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  registerBrowserRoutePartitionRetentionProbe
} from '../partitions/browser-route-partition-retention'
import { BrowserRouteSessionRegistry } from './browser-route-session-registry'
import { BrowserRouteWebContentsRegistry } from '../guest-authority/browser-route-webcontents-registry'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'

const routeWebContentsRegistryRef: {
  current: BrowserRouteWebContentsRegistry | null
} = { current: null }

const currentBindingStore = (): BrowserRoutePartitionBindingStore =>
  currentBrowserRoutePartitionBindingStore({
    isPartitionRetained: isBrowserRoutePartitionRetainedByAnyOwner
  })

const bindingStore = {
  get: (partition: string): string | null => currentBindingStore().get(partition),
  listBindings: () => currentBindingStore().listBindings(),
  set: (
    partition: string,
    fingerprint: string,
    storageScope: string,
    alias?: string
  ): readonly string[] => currentBindingStore().set(partition, fingerprint, storageScope, alias),
  touch: (partition: string): void => currentBindingStore().touch(partition),
  findPartitionByFingerprint: (fingerprint: string): string | null =>
    currentBindingStore().findPartitionByFingerprint(fingerprint),
  rebind: (partition: string, fingerprint: string, storageScope: string, alias?: string): void =>
    currentBindingStore().rebind(partition, fingerprint, storageScope, alias)
}

export const browserRouteSessionRegistry = new BrowserRouteSessionRegistry({
  validateProfile: validateBrowserRouteProfile,
  getSession: (partition) => session.fromPartition(partition),
  setupPolicies: async ({ partition, browserProfileId, profileMetadata, viewer }) => {
    // Default profiles arrive without metadata.
    const profile = profileMetadata
      ? { ...BrowserClientProfileMetadata.parse(profileMetadata), partition, source: null }
      : browserSessionRegistry.getProfile(browserProfileId)
    if (!profile) {
      throw new Error('browser_route_partition_profile_unavailable')
    }
    // Keep remote profile permissions in the session; their ids may collide with local profiles.
    // The server's agents can script these pages, so pages never read the desktop clipboard.
    await installBrowserRoutePartitionPolicies(profile, partition, {
      sitePermissions: 'session',
      clipboardRead: false
    })
    // A teammate's 0.0.0.0/[::] would go direct to this machine; it means the host's loopback.
    setBrowserSessionRedirectUnspecifiedToLoopback(
      session.fromPartition(partition),
      viewer === 'teammate'
    )
  },
  clearPolicies: ({ partition }) => {
    setBrowserSessionRedirectUnspecifiedToLoopback(session.fromPartition(partition), false)
    browserSessionRegistry.clearRoutePartitionPolicies(partition)
  },
  retirePageAuthority: (retirement) =>
    routeWebContentsRegistryRef.current?.retirePageAuthority(retirement) ?? false,
  bindingStore,
  releaseEvictedPartitions: (partitions) => {
    void releaseEvictedBrowserRoutePartitionStorage(
      partitions,
      isBrowserRoutePartitionRetainedByAnyOwner
    )
  }
})

registerBrowserRoutePartitionRetentionProbe((partition) =>
  browserRouteSessionRegistry.isPartitionRetained(partition)
)

export const browserRouteWebContentsRegistry = new BrowserRouteWebContentsRegistry({
  getPartitionForSession: (routeSession) =>
    browserRouteSessionRegistry.getPartitionForSession(routeSession),
  getPreparedPageAuthority: (page) => browserRouteSessionRegistry.getPreparedPageAuthority(page),
  rekeyPreparedPage: (previous, next) =>
    browserRouteSessionRegistry.rekeyPreparedPage(previous, next),
  retirePreparedPage: (page) => browserRouteSessionRegistry.retirePreparedPage(page),
  retirePreparedPagesOwnedByRenderer: (rendererWebContentsId) =>
    browserRouteSessionRegistry.retirePreparedPagesOwnedByRenderer(rendererWebContentsId),
  reportBlockedPopup: (blocked) => getLoadedBrowserManager()?.reportRouteGuestPopupBlocked(blocked),
  popupReleased: (opener) => getLoadedBrowserManager()?.invalidateGuestMemoryProtection(opener),
  openNewTabPopup: (source, request, observed, childOpener) =>
    getLoadedBrowserManager()?.openNewTabPopup(source, request, observed, childOpener) ?? false,
  releaseAgentLead: (openerWebContentsId) =>
    getLoadedBrowserManager()?.releaseAgentLead(openerWebContentsId),
  isAgentCommandShownHere: (webContentsId) =>
    getLoadedBrowserManager()?.isAgentCommandShownHere(webContentsId) ?? false,
  isPersonCommandRunning: (webContentsId) =>
    getLoadedBrowserManager()?.isPersonCommandRunning(webContentsId) ?? false
})
routeWebContentsRegistryRef.current = browserRouteWebContentsRegistry

// Identify route guests and popups so downloads fail closed when remote ownership is unavailable.
setBrowserClientRouteWebContentsProbe((webContentsId) => {
  if (isBrowserRouteGuestPopup(webContentsId)) {
    return true
  }
  const contents = webContents.fromId(webContentsId)
  return Boolean(
    contents &&
    !contents.isDestroyed() &&
    browserRouteSessionRegistry.getPartitionForSession(contents.session) !== null
  )
})
