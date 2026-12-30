import type { HostedPages, HostedPageChange } from '#shared/backend/backend-hosted-browser'
import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { PairedRuntimeTunnelSubscribe } from '../../network/execution-routes/paired-runtime-browser-network-transport'
import { BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type { BrowserRouteViewer } from '../../routing/sessions/browser-route-session-policy'
import { sharedHostKey } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { recordClientHostViewer } from './paired-runtime-browser-client-host-viewers'
import { publishClientHostLost } from './paired-runtime-browser-client-host-loss'
import path from 'node:path'
import {
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY
} from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY,
  type BrowserClientHostLeaseAuthority
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  BrowserClientNetworkRouteRegistry,
  type BrowserClientNetworkRoute
} from '../../network/client-routes/browser-client-network-route-registry'
import {
  browserAuthorityExecutionHostStorageIdentity,
  legacyBrowserNativeExecutionHostStorageIdentity
} from '../../routing/identity/browser-execution-host-storage-identity'
import { getBrowserClientHostId } from './browser-client-host-id'
import { deriveBrowserRoutePartitionStorageScope } from '../../routing/partitions/browser-route-identity'
import { BrowserClientDownloadRelay } from '../file-transfers/browser-client-download-relay'
import { BrowserClientFileChannelTransport } from '../file-transfers/browser-client-file-channel-transport'
import { registerBrowserClientHostEnvironmentRoutes } from './browser-client-host-environment-routes'
import { BrowserClientPageMetadataLeaseSource } from '../../client-pages/renderer/browser-client-page-metadata-source'
import { BrowserClientPageCommandExecutor } from '../../client-pages/execution/browser-client-page-command-executor'
import { createBrowserClientPageGuestBinding } from '../../client-pages/lifecycle/browser-client-page-guest-binding'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { browserClientFileStagingRoot } from '../file-transfers/browser-client-file-staging-root'
import { BrowserClientUploadStaging } from '../file-transfers/browser-client-upload-staging'
import {
  executeBrowserClientPageAutomation,
  retireBrowserClientPageAutomation
} from '../../client-pages/execution/browser-client-page-automation-runtime'
import {
  readBrowserClientGuestUrl,
  selectBrowserClientPageRenderer,
  whenBrowserClientPageRendererAvailable
} from '../../client-pages/renderer/browser-client-page-renderer-runtime'
import { PairedRuntimeBrowserClientHostComposition } from './paired-runtime-browser-client-host-composition'
import { PairedRuntimeBrowserClientHost } from './paired-runtime-browser-client-host'
import {
  PairedRuntimeBrowserClientHostRegistry,
  type PairedRuntimeBrowserClientHostStart
} from './paired-runtime-browser-client-host-registry'
import { PairedRuntimeBrowserNetworkRoute } from '../../network/execution-routes/paired-runtime-browser-network-route'
import { derivePairedRuntimeBrowserAuthorityIdentity } from '../leases/paired-runtime-browser-authority-identity'
import type { BrowserClientPageAuthorityIdentity } from '../../client-pages/execution/browser-client-page-command-executor-dependencies'
import {
  browserRouteSessionRegistry,
  browserRouteWebContentsRegistry
} from '../../routing/sessions/browser-route-session-runtime'
import {
  clientHostRouteIdentities,
  configurePairedRuntimeBrowserClientHostsForOrcaProfile,
  getActivePairedRuntimeBrowserOrcaProfileId,
  getPairedRuntimeBrowserClientRouteIdentity,
  pairedRuntimeBrowserClientHostId,
  pairedRuntimeBrowserClientHostsPage,
  registerPairedRuntimeBrowserClientHostPageQuery,
  type ClientHostRouteIdentity
} from './paired-runtime-browser-client-host-state'

export {
  configurePairedRuntimeBrowserClientHostsForOrcaProfile,
  getPairedRuntimeBrowserClientRouteIdentity,
  pairedRuntimeBrowserClientHostId,
  pairedRuntimeBrowserClientHostsPage,
  type ClientHostRouteIdentity
}

type ProductionBrowserClientHostStart = PairedRuntimeBrowserClientHostStart &
  BrowserClientPageAuthorityIdentity & {
    sockets?: {
      viewHost?: string
      viewer: BrowserRouteViewer
      hostedPagesChanged(read: () => HostedPages, change?: HostedPageChange): void
      hostedLease(server: PairedRuntimeBrowserClientHostStart): PairedRuntimeTunnelSubscribe
      hostedRoute(
        server: PairedRuntimeBrowserClientHostStart,
        authority: BrowserClientHostLeaseAuthority,
        executionHost: BrowserNetworkExecutionHost,
        unavailable: (error: Error) => void,
        viewer: BrowserRouteViewer
      ): BrowserClientNetworkRoute
    }
    connection: PairedRuntimeConnection
    orcaProfileId: string
    storageScope: string
    environmentLabel: string
    /** Decided once when the host starts: a share ending later can't turn a teammate's pages into the owner's. */
    viewer: BrowserRouteViewer
  }

const pageReaders = new Map<string, { read: () => string[]; viewHost?: string }>()
let publishPages: (() => void) | undefined

function readPages() {
  return {
    clientId: getBrowserClientHostId(),
    environments: Array.from(clientHostRouteIdentities.keys(), (environmentId) => {
      const entry = pageReaders.get(environmentId)
      return { environmentId, pages: entry?.read() ?? [], viewHost: entry?.viewHost }
    })
  }
}

const browserClientHosts =
  new PairedRuntimeBrowserClientHostRegistry<ProductionBrowserClientHostStart>({
    createComposition: (input, { onActivitySettled }) => {
      // Authority replacement rebinds this composition-owned transport to the new lease.
      const fileChannel = new BrowserClientFileChannelTransport()
      const stagingRoot = browserClientFileStagingRoot(input.environmentId)
      const uploadStaging = new BrowserClientUploadStaging(path.join(stagingRoot, 'uploads'))
      let executor: BrowserClientPageCommandExecutor | null = null
      const downloadRelay = new BrowserClientDownloadRelay({
        stagingRoot: path.join(stagingRoot, 'downloads'),
        hostLabel: input.environmentLabel,
        transport: fileChannel,
        resolvePage: (webContentsId) => executor?.findPageByWebContentsId(webContentsId)
      })
      const routes = registerBrowserClientHostEnvironmentRoutes(
        input.environmentId,
        downloadRelay,
        (browserPageId) => executor?.pageCookieJar(browserPageId) ?? null
      )
      const pageMetadata = new BrowserClientPageMetadataLeaseSource()
      const releaseViewer = recordClientHostViewer(input.environmentId, input.viewer)
      return new PairedRuntimeBrowserClientHostComposition({
        onClosing: () => {
          if (input.sockets) {
            pageReaders.delete(input.environmentId)
            publishPages?.()
          }
          releaseViewer()
          routes.release()
        },
        initialInput: input,
        createRoutes: (next, authority) => createNetworkRoutes(next, authority, input.viewer),
        createExecutor: (next, { retainNetworkRoute, onPageUnavailable }) => {
          const { sockets, environmentId } = input
          executor = new BrowserClientPageCommandExecutor({
            onHostedPagesChanged: sockets
              ? (page): void =>
                  sockets.hostedPagesChanged(readPages, [
                    environmentId,
                    page,
                    browserClientHosts.hostsPage(environmentId, page)
                  ])
              : undefined,
            orcaProfileId: next.orcaProfileId,
            authorityConnectionIdentity: next.authorityConnectionIdentity,
            pairingAuthorityConnectionIdentity: next.pairingAuthorityConnectionIdentity,
            legacyAuthorityConnectionIdentity: next.legacyAuthorityConnectionIdentity,
            storageScope: next.storageScope,
            retainNetworkRoute,
            selectRenderer: selectBrowserClientPageRenderer,
            readGuestUrl: readBrowserClientGuestUrl,
            routeSessions: browserRouteSessionRegistry,
            routeWebContents: browserRouteWebContentsRegistry,
            guestBinding: createBrowserClientPageGuestBinding(browserManager),
            executeAutomation: executeBrowserClientPageAutomation,
            retireAutomation: retireBrowserClientPageAutomation,
            fileChannel,
            uploadStaging,
            pageMetadata,
            claimRelayedDownload: (guestWebContentsId) =>
              browserManager.downloadClaims.claimNext(guestWebContentsId, null),
            // A window reload loses every guest before its new renderer attaches; recreating them earlier fails for good.
            onPageUnavailable: (browserPageId, generation) =>
              whenBrowserClientPageRendererAvailable(() =>
                onPageUnavailable(browserPageId, generation)
              )
          })
          if (input.sockets) {
            pageReaders.set(input.environmentId, {
              read: () => executor?.hostedPageIds() ?? [],
              viewHost: input.sockets.viewHost
            })
            if (clientHostRouteIdentities.has(input.environmentId)) {
              publishPages?.()
            }
          }
          return executor
        },
        createHost: (
          next,
          { handler, getPageInventory, onAuthority, onTransportLost, onReconnected, onError }
        ) => {
          const host = new PairedRuntimeBrowserClientHost({
            environmentId: input.environmentId,
            connection: next.connection,
            subscribe: next.sockets?.hostedLease(next),
            authorityRuntimeId: next.authorityRuntimeId,
            browserHostClientId: getBrowserClientHostId(),
            hostCapabilities: [
              'webview',
              BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
              BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY,
              BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY,
              BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
              BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
              BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY,
              BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY
            ],
            handler,
            acquireInitialization: (event) => executor?.acquireInitialization(event),
            getPageInventory,
            pageReconciliationProtocolVersion: 1,
            fileChannelProtocolVersion: 1,
            onAuthority,
            onTransportLost,
            onReconnected: (authority) => {
              onReconnected(authority)
              executor?.pageMetadata.sendUnsent()
            },
            onError
          })
          fileChannel.bind(host)
          pageMetadata.bind(host)
          return host
        },
        onError: (error) => retireFailedEnvironmentHost(input.environmentId, error),
        onActivitySettled
      })
    }
  })

registerPairedRuntimeBrowserClientHostPageQuery((environmentId, browserPageId) =>
  browserClientHosts.hostsPage(environmentId, browserPageId)
)

export async function startPairedRuntimeBrowserClientHost(options: {
  sockets?: ProductionBrowserClientHostStart['sockets']
  isCurrent?: () => boolean
  environment: KnownRuntimeEnvironment
  authorityRuntimeId: string
}): Promise<BrowserClientHostLeaseAuthority> {
  const orcaProfileId = getActivePairedRuntimeBrowserOrcaProfileId()
  if (!orcaProfileId) {
    throw new Error('paired_runtime_browser_client_host_profile_unavailable')
  }
  const pairingRevision = options.environment.pairingRevision ?? options.environment.createdAt
  const connection = getPreferredPairedRuntimeConnection(options.environment)
  const storageScope = deriveBrowserRoutePartitionStorageScope({
    orcaProfileId,
    environmentId: options.environment.id
  })
  const authorityIdentity = derivePairedRuntimeBrowserAuthorityIdentity({
    orcaProfileId,
    environment: options.environment,
    pairingRevision,
    authorityRuntimeId: options.authorityRuntimeId,
    connection
  })
  const routeIdentity: ClientHostRouteIdentity = {
    orcaProfileId,
    storageScope,
    ...authorityIdentity,
    // Settings-level cookie imports target the server itself.
    executionHostIdentity: browserAuthorityExecutionHostStorageIdentity(storageScope),
    legacyExecutionHostIdentity: legacyBrowserNativeExecutionHostStorageIdentity(
      options.authorityRuntimeId
    )
  }
  const sockets = options.sockets
  // Only the core has the kept shares in backend mode.
  const viewer = sockets
    ? sockets.viewer
    : sharedHostKey(options.environment.id)
      ? 'teammate'
      : 'own-computer'
  if (viewer !== 'teammate' && viewer !== 'own-computer') {
    throw new Error('browser_client_host_viewer_unavailable')
  }
  if (sockets) {
    const { hostedPagesChanged } = sockets
    publishPages ??= () => hostedPagesChanged(readPages)
  }
  const authority = await browserClientHosts.start({
    sockets: options.sockets,
    environmentId: options.environment.id,
    pairingRevision,
    authorityRuntimeId: options.authorityRuntimeId,
    connection,
    orcaProfileId,
    storageScope: routeIdentity.storageScope,
    environmentLabel: options.environment.name,
    viewer,
    ...authorityIdentity
  })
  if (options.isCurrent && !options.isCurrent()) {
    throw new Error('browser_client_host_pairing_changed')
  }
  const reader = sockets && pageReaders.get(options.environment.id)
  if (sockets && reader && reader.viewHost !== sockets.viewHost) {
    reader.viewHost = sockets.viewHost
    publishPages?.()
  }
  const previous = clientHostRouteIdentities.get(options.environment.id)
  // An in-flight cookie clear uses object identity to detect route replacement.
  if (JSON.stringify(previous) !== JSON.stringify(routeIdentity)) {
    clientHostRouteIdentities.set(options.environment.id, routeIdentity)
    notifyRouteProfilesChanged()
  }
  return authority
}

export function closePairedRuntimeBrowserClientHostEnvironment(
  environmentId: string,
  error?: Error
): Promise<boolean> {
  if (clientHostRouteIdentities.delete(environmentId)) {
    notifyRouteProfilesChanged()
  }
  return browserClientHosts.closeEnvironment(environmentId, error)
}

/** Waits for pages to release their partitions before callers clear storage. */
export function retirePairedRuntimeBrowserClientHostEnvironment(
  environmentId: string,
  error?: Error
): Promise<boolean> {
  if (clientHostRouteIdentities.delete(environmentId)) {
    notifyRouteProfilesChanged()
  }
  return browserClientHosts.retireEnvironment(environmentId, error)
}

export function shutdownPairedRuntimeBrowserClientHosts(): Promise<void> {
  if (clientHostRouteIdentities.size > 0) {
    clientHostRouteIdentities.clear()
    notifyRouteProfilesChanged()
  }
  return browserClientHosts.close()
}

function createNetworkRoutes(
  input: ProductionBrowserClientHostStart,
  authority: BrowserClientHostLeaseAuthority,
  viewer: BrowserRouteViewer
): BrowserClientNetworkRouteRegistry {
  const { environmentId, connection, storageScope: authorityStorageKey } = input
  const onUnavailable = (error: Error) => retireFailedEnvironmentHost(environmentId, error)
  return new BrowserClientNetworkRouteRegistry({
    authority,
    authorityStorageKey,
    viewer,
    createRoute: (executionHost) =>
      input.sockets?.hostedRoute(input, authority, executionHost, onUnavailable, viewer) ??
      new PairedRuntimeBrowserNetworkRoute({
        environmentId,
        connection,
        lease: authority,
        executionHost,
        executionHostRevision: executionHost.kind === 'native' ? executionHost.revision : 0,
        onError: reportBrowserClientHostError,
        // Retire the host after bounded recovery fails so its pages cannot keep issuing doomed requests.
        onUnavailable
      })
  })
}

function reportBrowserClientHostError(error: Error): void {
  console.warn('[browser-client-host] Client host unavailable:', error.message)
}

function retireFailedEnvironmentHost(environmentId: string, error: Error): void {
  reportBrowserClientHostError(error)
  // Retire the route identity too, or cookie imports could target a dead partition.
  void closePairedRuntimeBrowserClientHostEnvironment(environmentId, error).catch((closeError) => {
    console.warn('[browser-client-host] Failed client host retirement:', errorMessage(closeError))
  })
  publishClientHostLost(environmentId, error)
}

function notifyRouteProfilesChanged(): void {
  publishPages?.()
  try {
    browserSessionRegistry.onProfilesChanged?.()
  } catch (error) {
    console.warn('[browser-client-host] Profile notification failed:', error)
  }
}
