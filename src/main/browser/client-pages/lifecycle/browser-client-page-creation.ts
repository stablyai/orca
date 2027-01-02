import type { BrowserClientHostCommandEvent } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { createBrowserClientPageCleanup } from './browser-client-page-cleanup'
import type { BrowserClientPageNetworkRoute as RetainedNetworkRoute } from '../../network/client-routes/browser-client-page-network-route'
import type { BrowserClientPageRenderer } from '../renderer/browser-client-page-renderer-contract'
import {
  assertBrowserClientPageCommandNotAborted,
  assertCurrentBrowserClientPageRenderer
} from '../execution/browser-client-page-command-admission'
import { browserClientPageIdentity } from '../renderer/browser-client-page-renderer-contract'
import type { BrowserClientPageAuthorityIdentity } from '../execution/browser-client-page-command-executor-dependencies'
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
  routeSessions: Pick<BrowserRouteSessionRegistry, 'preparePage'>
  routeWebContents: BrowserClientPageLifecycleRegistry
  guestBinding: BrowserClientPageGuestBinding
  retainFailedCleanup?: (cleanup: () => Promise<void>) => void
  /** Leaves the guest without a first load, the only state Chromium restores a history into. */
  restoresHistory?: boolean
}

type CreatePageCommand = Extract<BrowserClientHostCommandEvent['command'], { type: 'createPage' }>

/** Names the page's session, also by the identities that older builds know it by. */
function routeSessionRequest(
  dependencies: BrowserClientPageCreationDependencies,
  event: BrowserClientHostCommandEvent,
  command: CreatePageCommand,
  route: RetainedNetworkRoute,
  renderer: BrowserClientPageRenderer
): Parameters<BrowserRouteSessionRegistry['preparePage']>[0] {
  return {
    ...(command.profile ? { profileMetadata: command.profile } : {}),
    identity: {
      orcaProfileId: dependencies.orcaProfileId,
      browserProfileId: command.browserProfileId,
      authorityConnectionIdentity: dependencies.authorityConnectionIdentity,
      executionHostIdentity: route.executionHostIdentity
    },
    compatibleIdentity: {
      orcaProfileId: dependencies.orcaProfileId,
      browserProfileId: command.browserProfileId,
      authorityConnectionIdentity: dependencies.pairingAuthorityConnectionIdentity,
      executionHostIdentity: route.executionHostIdentity
    },
    legacyIdentity: {
      orcaProfileId: dependencies.orcaProfileId,
      browserProfileId: command.browserProfileId,
      authorityConnectionIdentity: dependencies.legacyAuthorityConnectionIdentity,
      executionHostIdentity: route.legacyExecutionHostIdentity
    },
    storageScope: dependencies.storageScope,
    browserPageId: event.browserPageId,
    pageHostGeneration: event.pageHostGeneration,
    rendererWebContentsId: renderer.rendererWebContentsId,
    proxy: route.proxy,
    viewer: route.viewer
  }
}

function admitGuest(
  routeWebContents: BrowserClientPageLifecycleRegistry,
  registration: BrowserRoutePageGuestIdentity
): void {
  if (!routeWebContents.registerGuest(registration)) {
    throw new BrowserClientPageCommandError('browser_client_page_guest_registration_failed')
  }
  if (!routeWebContents.grantNavigation(registration)) {
    throw new BrowserClientPageCommandError('browser_client_page_navigation_grant_failed')
  }
}

function createEventWithoutFirstLoad(
  event: BrowserClientHostCommandEvent,
  command: CreatePageCommand
): BrowserClientHostCommandEvent {
  const { initialUrl: _initialUrl, deferred: _deferred, ...createCommand } = command
  return { ...event, command: createCommand }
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
    routeSession = await dependencies.routeSessions.preparePage(
      routeSessionRequest(dependencies, event, event.command, route, renderer)
    )
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    assertCurrentBrowserClientPageRenderer(renderer)
    const page = browserClientPageIdentity(event, routeSession.partition)
    mountAttempted = true
    const mounted = await renderer.mountPage(page, signal, {
      restoresHistory: dependencies.restoresHistory
    })
    registration = {
      ...page,
      rendererWebContentsId: renderer.rendererWebContentsId,
      webContentsId: mounted.webContentsId
    }
    lifecycleClaim = dependencies.routeWebContents.claimGuestLifecycle(registration)
    if (!lifecycleClaim) {
      throw new BrowserClientPageCommandError('browser_client_page_guest_observation_failed')
    }
    if (dependencies.restoresHistory) {
      // The blank bootstrap load waits for extensions; without one, wait here.
      await dependencies.routeWebContents.whenGuestExtensionsReady?.(lifecycleClaim)
    }
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    assertCurrentBrowserClientPageRenderer(renderer)
    admitGuest(dependencies.routeWebContents, registration)
    // Bind before navigation so downloads can resolve their owning page immediately.
    dependencies.guestBinding.bind({
      registration,
      browserProfileId: event.command.browserProfileId
    })
    guestBound = true
    assertAvailable()
    const retainedPage = {
      generation: event.pageHostGeneration,
      createEvent: createEventWithoutFirstLoad(event, event.command),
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
