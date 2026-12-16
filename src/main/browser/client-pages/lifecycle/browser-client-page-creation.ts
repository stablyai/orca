import { BrowserRouteCookieRestoreError } from '../../routing/sessions/browser-route-cookie-restore-error'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { createBrowserClientPageCleanup } from './browser-client-page-cleanup'
import type { BrowserClientPageNetworkRoute as RetainedNetworkRoute } from '../../network/client-routes/browser-client-page-network-route'
import type { BrowserClientPageRenderer } from '../renderer/browser-client-page-renderer-contract'
import {
  assertBrowserClientPageCommandNotAborted,
  assertCurrentBrowserClientPageRenderer
} from '../execution/browser-client-page-command-admission'
import { browserClientPageIdentity } from '../renderer/browser-client-page-renderer-contract'
import type {
  BrowserClientPageAuthorityIdentity,
  BrowserClientPageCommandExecutorDependencies
} from '../execution/browser-client-page-command-executor-dependencies'
import { BrowserClientPageCommandError } from '../execution/browser-client-page-command-failure'
import type { BrowserClientPageGuestBinding } from './browser-client-page-guest-binding'
import { createBrowserClientPageInventory } from './browser-client-page-inventory'
import type {
  BrowserClientPageLifecycleRegistry,
  BrowserClientRetainedPage
} from './browser-client-page-retained-state'
import type {
  BrowserRouteGuestLifecycleClaim,
  BrowserRoutePageGuestIdentity
} from '../../routing/guest-authority/browser-route-page-authority'
import type { BrowserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-registry'
import type { BrowserRouteSessionHandle } from '../../routing/sessions/browser-route-session-state'

type BrowserClientPageCreationDependencies = BrowserClientPageAuthorityIdentity & {
  orcaProfileId: string
  storageScope: string
  retainNetworkRoute(executionHostKey: string, signal: AbortSignal): Promise<RetainedNetworkRoute>
  retireSupersededExecutionHostPages(route: RetainedNetworkRoute): Promise<void>
  selectRenderer(): BrowserClientPageRenderer
  onCookieRestoreFailure?: BrowserClientPageCommandExecutorDependencies['onCookieRestoreFailure']
  routeSessions: Pick<BrowserRouteSessionRegistry, 'preparePage'>
  routeWebContents: BrowserClientPageLifecycleRegistry
  guestBinding: BrowserClientPageGuestBinding
  retainFailedCleanup?: (cleanup: () => Promise<void>) => void
}

export async function createReservedBrowserClientPage(
  dependencies: BrowserClientPageCreationDependencies,
  event: BrowserClientHostCommandEvent,
  signal: AbortSignal,
  assertAvailable: () => void,
  commit: (page: BrowserClientRetainedPage) => void
): Promise<BrowserClientRetainedPage> {
  if (event.command.type !== 'createPage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  assertBrowserClientPageCommandNotAborted(signal)
  let route: RetainedNetworkRoute | null = null
  let routeSession: BrowserRouteSessionHandle | null = null
  let renderer: BrowserClientPageRenderer | null = null
  let registration: BrowserRoutePageGuestIdentity | null = null
  let lifecycleClaim: BrowserRouteGuestLifecycleClaim | null = null
  let mountAttempted = false
  let guestBound = false
  try {
    route = await dependencies.retainNetworkRoute(event.command.executionHostKey, signal)
    if (route.key !== event.command.executionHostKey) {
      throw new BrowserClientPageCommandError('browser_client_page_execution_host_stale')
    }
    if (event.command.initialUrl === undefined) {
      await dependencies.retireSupersededExecutionHostPages(route)
    }
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    renderer = dependencies.selectRenderer()
    assertCurrentBrowserClientPageRenderer(renderer)
    routeSession = await dependencies.routeSessions.preparePage({
      ...(event.command.profile ? { profileMetadata: event.command.profile } : {}),
      identity: {
        orcaProfileId: dependencies.orcaProfileId,
        browserProfileId: event.command.browserProfileId,
        authorityConnectionIdentity: dependencies.authorityConnectionIdentity,
        executionHostIdentity: route.executionHostIdentity
      },
      compatibleIdentity: {
        orcaProfileId: dependencies.orcaProfileId,
        browserProfileId: event.command.browserProfileId,
        authorityConnectionIdentity: dependencies.pairingAuthorityConnectionIdentity,
        executionHostIdentity: route.executionHostIdentity
      },
      legacyIdentity: {
        orcaProfileId: dependencies.orcaProfileId,
        browserProfileId: event.command.browserProfileId,
        authorityConnectionIdentity: dependencies.legacyAuthorityConnectionIdentity,
        executionHostIdentity: route.legacyExecutionHostIdentity
      },
      storageScope: dependencies.storageScope,
      browserPageId: event.browserPageId,
      pageHostGeneration: event.pageHostGeneration,
      rendererWebContentsId: renderer.rendererWebContentsId,
      proxyEndpoint: route.proxyEndpoint,
      viewer: route.viewer
    })
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    assertCurrentBrowserClientPageRenderer(renderer)
    const page = browserClientPageIdentity(event, routeSession.partition)
    mountAttempted = true
    const mounted = await renderer.mountPage(page, signal)
    registration = {
      ...page,
      rendererWebContentsId: renderer.rendererWebContentsId,
      webContentsId: mounted.webContentsId
    }
    lifecycleClaim = dependencies.routeWebContents.claimGuestLifecycle(registration)
    if (!lifecycleClaim) {
      throw new BrowserClientPageCommandError('browser_client_page_guest_observation_failed')
    }
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    assertCurrentBrowserClientPageRenderer(renderer)
    if (!dependencies.routeWebContents.registerGuest(registration)) {
      throw new BrowserClientPageCommandError('browser_client_page_guest_registration_failed')
    }
    if (!dependencies.routeWebContents.grantNavigation(registration)) {
      throw new BrowserClientPageCommandError('browser_client_page_navigation_grant_failed')
    }
    // Bind before navigation so downloads can resolve their owning page immediately.
    dependencies.guestBinding.bind({
      registration,
      browserProfileId: event.command.browserProfileId
    })
    guestBound = true
    assertAvailable()
    const { initialUrl: _initialUrl, deferred: _deferred, ...createCommand } = event.command
    const retainedPage = {
      generation: event.pageHostGeneration,
      createEvent: { ...event, command: createCommand },
      inventory: createBrowserClientPageInventory(
        event,
        event.command.initialUrl === undefined ? 'active' : 'outcomeUnknown'
      ),
      registration,
      lifecycleClaim,
      renderer,
      route,
      routeSession,
      retiring: null,
      reconciling: false
    }
    commit(retainedPage)
    return retainedPage
  } catch (error) {
    if (
      error instanceof BrowserRouteCookieRestoreError &&
      !signal.aborted &&
      renderer?.isCurrent()
    ) {
      try {
        dependencies.onCookieRestoreFailure?.({
          error,
          rendererWebContentsId: renderer.rendererWebContentsId,
          profileId: event.command.browserProfileId,
          profileLabel: event.command.profile?.label,
          executionHostKey: event.command.executionHostKey,
          authorityConnectionIdentity: dependencies.authorityConnectionIdentity
        })
      } catch {
        // A disappearing renderer must not prevent route cleanup.
      }
    }
    if (guestBound && registration) {
      dependencies.guestBinding.release(registration)
    }
    const target = {
      guestMayExist: mountAttempted,
      lifecycleClaim,
      renderer,
      rendererPages: routeSession ? [browserClientPageIdentity(event, routeSession.partition)] : [],
      route,
      routeSession
    }
    const cleanup = createBrowserClientPageCleanup(dependencies.routeWebContents, target)
    try {
      await cleanup()
    } catch (cleanupError) {
      dependencies.retainFailedCleanup?.(cleanup)
      throw new BrowserClientPageCommandError('browser_client_page_cleanup_failed', {
        cause: new AggregateError([error, cleanupError], 'Browser client page creation failed')
      })
    }
    throw error
  }
}
