import { createBridgeRpcClient } from '../bridge-rpc-client'
import type { BridgeRpcClient } from '../client-state/bridge-rpc-client-contract'
import type { BridgeRpcClientDiagnostic } from '../client-state/bridge-client-diagnostics'
import type { BridgeShellSession } from '../client-state/bridge-client-session'
import { splitComputerChannels, type ComputerChannels } from '../app-page/page-computers'
import type { BridgeInitRoute } from '../protocol/bridge-init-route'
import { createFlingStop } from './page-fling'
import {
  createOrcaBridgePageTransport,
  readOrcaBridgePageChannel
} from './orca-bridge-page-channel'

// Stamp boot progress to distinguish no script, thrown startup and unanswered shell; unbridged and shell-too-old are terminal states.
type PageMountState = 'started' | 'unbridged' | 'shell-too-old' | 'shell-ready' | 'mounted'

const PAGE_MOUNT_STATE_KEY = 'orcaWebEntry'
const PAGE_SESSION_ID_KEY = 'orcaWebSessionId'
const PAGE_BUILD_ID_KEY = 'orcaWebBuildId'

export type PageMountTarget = { dataset: DOMStringMap }

export function stampPageMountState(target: PageMountTarget, state: PageMountState): void {
  target.dataset[PAGE_MOUNT_STATE_KEY] = state
}

function createPageDiagnosticReporter(): (diagnostic: BridgeRpcClientDiagnostic) => void {
  const reported = new Set<BridgeRpcClientDiagnostic['kind']>()
  return (diagnostic) => {
    if (reported.has(diagnostic.kind)) {
      return
    }
    reported.add(diagnostic.kind)
    console.warn('[page-bridge]', diagnostic.kind, diagnostic)
  }
}

// Create one client before render: the channel’s single onmessage slot would let a second silently steal frames.
// An app page's other clients take the channel's remaining ports; a computer's page never opens one.
export function createShellPageClient(onParked?: (pathname: string) => void): {
  client: BridgeRpcClient
  channels: ComputerChannels
} | null {
  const channel = readOrcaBridgePageChannel()
  if (channel === null) {
    return null
  }
  const channels = splitComputerChannels(channel)
  const client = createBridgeRpcClient({
    ...createOrcaBridgePageTransport(channels.own),
    onDiagnostic: createPageDiagnosticReporter(),
    onBack: createFlingStop(),
    ...(onParked === undefined ? {} : { onParked })
  })
  return { client, channels }
}

function shellRouteHref(route: BridgeInitRoute): string {
  const search = new URLSearchParams(route.params ?? {}).toString()
  return search === '' ? route.pathname : `${route.pathname}?${search}`
}

type ShellPageBootstrapOptions = {
  target: PageMountTarget
  client: BridgeRpcClient | null
  replaceUrl: (href: string) => void
  mount: (client: BridgeRpcClient, session: BridgeShellSession) => void
  refuseUnroutedShell: () => void
}

// Wait for init to prime synchronous getters, then rewrite history before Expo Router mounts; the served / path names no screen.
// Without a channel or route, show the terminal explanation rather than guess a screen or wait forever.
export function bootstrapShellPage(options: ShellPageBootstrapOptions): void {
  const { target, client, replaceUrl, mount, refuseUnroutedShell } = options
  if (client === null) {
    stampPageMountState(target, 'unbridged')
    return
  }
  const settleWithSession = (): boolean => {
    const session = client.getShellSession()
    if (session === null) {
      return false
    }
    target.dataset[PAGE_SESSION_ID_KEY] = session.sessionId
    target.dataset[PAGE_BUILD_ID_KEY] = session.buildId
    if (session.route === null) {
      // An older shell will never name a route in a later init; stop with the explanation instead of leaving a blank document waiting.
      stampPageMountState(target, 'shell-too-old')
      refuseUnroutedShell()
      return true
    }
    replaceUrl(shellRouteHref(session.route))
    stampPageMountState(target, 'shell-ready')
    mount(client, session)
    return true
  }
  if (settleWithSession()) {
    return
  }
  // Mount once per document; replacement sessions settle old work without adding a second router tree.
  client.onReady(() => {
    settleWithSession()
  })
}
