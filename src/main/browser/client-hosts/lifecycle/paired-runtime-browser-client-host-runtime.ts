import type { HostedBrowserRestartOutcome } from '#shared/backend/backend-hosted-browser'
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
      registerHostedServer(
        environmentId: string,
        viewHost?: string,
        hasPages?: () => boolean
      ): () => void
      hostedBrowserChange(id: string, page: string, held: boolean, refresh?: () => void): void
      reportRestartOutcome?(environmentId: string, outcome: HostedBrowserRestartOutcome): void
      hostedLease(
        server: PairedRuntimeBrowserClientHostStart,
        pages: BrowserClientPageCommandExecutor
      ): PairedRuntimeTunnelSubscribe
      hostedRoute(
        server: PairedRuntimeBrowserClientHostStart,
        authority: BrowserClientHostLeaseAuthority,
        executionHost: BrowserNetworkExecutionHost,
        unavailable: (error: Error) => void
      ): BrowserClientNetworkRoute
    }
    connection: PairedRuntimeConnection
    orcaProfileId: string
    storageScope: string
    environmentLabel: string
    /** Decided once when the host starts: a share ending later can't turn a teammate's pages into the owner's. */
    viewer: BrowserRouteViewer
  }

// An idle lease can end while its route is still available to phones.
const releaseHostedServer = new Map<string, () => void>()

function forgetRoute(environmentId: string): void {
  releaseHostedServer.get(environmentId)?.()
  releaseHostedServer.delete(environmentId)
  if (clientHostRouteIdentities.delete(environmentId)) {
    notifyRouteProfilesChanged()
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
      let host: PairedRuntimeBrowserClientHost | undefined
      const id = input.environmentId
      let sockets = input.sockets
      if (sockets) {
        releaseHostedServer.set(
          id,
          sockets.registerHostedServer(
            id,
            sockets.viewHost,
            () => (executor?.hostedPageIds().length ?? 0) > 0
          )
        )
      }
      return new PairedRuntimeBrowserClientHostComposition({
        onClosing: () => {
          if (!clientHostRouteIdentities.has(id)) {
            forgetRoute(id)
          } else if (sockets) {
            for (const page of executor?.hostedPageIds() ?? []) {
              sockets.hostedBrowserChange(id, page, false)
            }
          }
          sockets = undefined
          releaseViewer()
          routes.release()
        },
        initialInput: input,
        createRoutes: (next, authority) => createNetworkRoutes(next, authority, input.viewer),
        createExecutor: (next, { retainNetworkRoute, onPageUnavailable }) => {
          executor = new BrowserClientPageCommandExecutor({
            onMembershipChange: sockets
              ? (page, held) =>
                  sockets?.hostedBrowserChange(id, page, held, () => {
                    void host?.refreshPageInventory().catch(reportBrowserClientHostError)
                  })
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
          return executor
        },
        createHost: (
          next,
          { handler, getPageInventory, onAuthority, onTransportLost, onReconnected, onError }
        ) => {
          host = new PairedRuntimeBrowserClientHost({
            environmentId: input.environmentId,
            connection: next.connection,
            subscribe: next.sockets?.hostedLease(next, executor!),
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
  // Only the core has the kept shares in backend mode.
  const viewer = options.sockets
    ? options.sockets.viewer
    : sharedHostKey(options.environment.id)
      ? 'teammate'
      : 'own-computer'
  if (viewer !== 'teammate' && viewer !== 'own-computer') {
    throw new Error('browser_client_host_viewer_unavailable')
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
  forgetRoute(environmentId)
  return browserClientHosts.closeEnvironment(environmentId, error)
}

/** Waits for pages to release their partitions before callers clear storage. */
export function retirePairedRuntimeBrowserClientHostEnvironment(
  environmentId: string,
  error?: Error
): Promise<boolean> {
  forgetRoute(environmentId)
  return browserClientHosts.retireEnvironment(environmentId, error)
}

export function shutdownPairedRuntimeBrowserClientHosts(): Promise<void> {
  releaseHostedServer.forEach((release) => release())
  releaseHostedServer.clear()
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
) {
  const { environmentId, connection, storageScope: authorityStorageKey, sockets } = input
  const onUnavailable = (error: Error) => retireFailedEnvironmentHost(environmentId, error)
  let proxyFailed = false
  const registry = new BrowserClientNetworkRouteRegistry({
    authority,
    authorityStorageKey,
    viewer,
    applyProxy: sockets
      ? async (proxy) => {
          try {
            await browserRouteSessionRegistry.applyProxy(proxy)
          } catch (error) {
            proxyFailed = true
            throw error
          }
        }
      : (proxy) => browserRouteSessionRegistry.applyProxy(proxy),
    createRoute: (executionHost) =>
      sockets?.hostedRoute(input, authority, executionHost, onUnavailable) ??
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
  if (!sockets) {
    return registry
  }
  let attempt = 0
  const baseSuspend = registry.suspend.bind(registry)
  const baseReconnect = registry.reconnect.bind(registry)
  registry.suspend = (error?: Error) => ((attempt += 1), baseSuspend(error))
  registry.reconnect = async () => {
    const current = attempt
    proxyFailed = false
    try {
      await baseReconnect()
      if (attempt === current) {
        sockets.reportRestartOutcome?.(environmentId, 'restored')
      }
    } catch (error) {
      const superseded =
        error instanceof Error &&
        error.message === 'browser_client_network_route_recovery_superseded'
      if (attempt === current && !superseded) {
        sockets.reportRestartOutcome?.(
          environmentId,
          proxyFailed ? 'proxy_change_failed' : 'route_failed'
        )
      }
      throw error
    }
  }
  return registry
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
  try {
    browserSessionRegistry.onProfilesChanged?.()
  } catch (error) {
    console.warn('[browser-client-host] Profile notification failed:', error)
  }
}
