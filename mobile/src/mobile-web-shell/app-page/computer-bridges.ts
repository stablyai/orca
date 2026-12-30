import { sharedAgentBridgeRoutes } from '../../bots/shared-agents/shared-agent-call-routing'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HostClientAcquisition } from '../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'
import { startRuntimeStatusProbe } from '../../transport/connection/runtime-status-probe'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { BRIDGE_DIRECT_PAIRINGS_VERB } from '../bridge/native-capabilities/bridge-direct-pairings-verb'
import type { BridgeNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import { BRIDGE_SHARED_AGENTS_VERB } from '../bridge/native-capabilities/bridge-shared-agents-verb'
import { BRIDGE_STORE_VERB } from '../bridge/native-capabilities/bridge-store-verb'
import { offlineRpcClient } from './offline-rpc-client'
import { computerTagBytes, type ComputerFrame } from '../bridge/app-page/computer-frames'
import { createBridgeHost } from '../host-bridge/bridge-host'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'

// What a computer's bridge serves on the phone: values kept per computer. Everything else is the document's own.
const COMPUTER_GRANTS = [BRIDGE_STORE_VERB, BRIDGE_SHARED_AGENTS_VERB, BRIDGE_DIRECT_PAIRINGS_VERB]

type Connections = Pick<
  RpcClientContextValue,
  | 'acquire'
  | 'release'
  | 'releaseAndCloseIfUnused'
  | 'getExistingClient'
  | 'getKnownState'
  | 'subscribeHostState'
  | 'getClientId'
>

type OpenComputer = {
  readonly acquisition: HostClientAcquisition
  /** The page's latest ready, answered again whenever the connection under it is replaced. */
  ready: string
  client: RpcClient | null
  host: BridgeHost | null
  stopClient: () => void
  stopState: () => void
}

export type ComputerBridges = {
  receive: (frame: ComputerFrame) => void
  dispose: () => void
}

function frameType(frame: string): 'ready' | 'close' | null {
  // Both are the page's shortest frames; anything longer is traffic and is never parsed twice.
  if (frame.length > 1024) {
    return null
  }
  try {
    const type: unknown = Reflect.get(JSON.parse(frame), 'type')
    return type === 'ready' || type === 'close' ? type : null
  } catch {
    return null
  }
}

/**
 * One bridge host per computer an app page is using, so caps, stream backlogs and the hold until a
 * computer's status is proven stay per computer. The page's `ready` opens one and holds that computer's
 * connection; its `close` lets go of both.
 */
export function createComputerBridges(args: {
  connections: Connections
  sessionId: string
  buildId: string
  isPaired: (hostId: string) => boolean
  post: (frame: ComputerFrame) => Promise<void>
  serveNativeVerb: (hostId: string, verb: BridgeNativeVerb, params: unknown) => Promise<unknown>
}): ComputerBridges {
  const { connections } = args
  const open = new Map<string, OpenComputer>()

  function attach(hostId: string, entry: OpenComputer, client: RpcClient): void {
    if (entry.client === client) {
      return
    }
    entry.stopClient()
    entry.client = client
    let status: HostStatusReply | null = null
    let stopProbe = () => {}
    const host = createBridgeHost({
      // Calls to an agent shared with this computer leave over the phone's own link, as on its pages.
      ...sharedAgentBridgeRoutes(client, hostId),
      post: (frame) => args.post({ hostId, frame }),
      hostId,
      frameOverheadBytes: computerTagBytes(hostId),
      buildId: args.buildId,
      sessionId: `${args.sessionId}.${encodeURIComponent(hostId)}`,
      sessionEstablished: false,
      route: { pathname: `/h/${encodeURIComponent(hostId)}` },
      pageRoutes: [],
      routeGrants: COMPUTER_GRANTS,
      readHostStatus: () => (client.getState() === 'connected' ? status : null),
      readClientIdentity: () => connections.getClientId(hostId),
      readStorage: () => ({ storage: {}, storageOversize: [] }),
      serveNativeVerb: (verb, params) => args.serveNativeVerb(hostId, verb, params),
      // The document's own bridge carries everything below; a computer's never declares the grants for it.
      onStorageWrite: () => {},
      onNavigate: () => {},
      onNavigateBack: () => 'nothing-to-pop',
      onExternalLink: () => {},
      onHaptic: () => {},
      onPageFault: () => {},
      onPageReady: () => {},
      onPagePainted: () => {},
      onPageBackClaim: () => {},
      onPageLocation: () => {},
      onRouteParamClear: () => {},
      onRouteRefused: () => {}
    })
    const follow = (): void => {
      stopProbe()
      stopProbe = () => {}
      status = null
      host.publishHostStatus()
      if (client.getState() === 'connected') {
        stopProbe = startRuntimeStatusProbe(client, (next) => {
          status = next
          host.publishHostStatus()
        })
      }
    }
    const stopState = client.onStateChange(follow)
    follow()
    entry.host = host
    entry.stopClient = () => {
      stopState()
      stopProbe()
      host.dispose()
      entry.host = null
      entry.client = null
    }
    host.receive(entry.ready)
  }

  function openComputer(hostId: string, ready: string): void {
    const entry: OpenComputer = {
      acquisition: {},
      ready,
      client: null,
      host: null,
      stopClient: () => {},
      stopState: () => {}
    }
    open.set(hostId, entry)
    // Its stored rows and state are the phone's, so the page has them before any connection exists.
    let told: ConnectionState | null = null
    const listeners = new Set<(state: ConnectionState) => void>()
    const waiting: RpcClient = {
      ...offlineRpcClient,
      // An open that failed leaves no entry to ask, only what was told as it failed.
      getState: () => connections.getKnownState(hostId) ?? told ?? 'connecting',
      onStateChange: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
    // The registry names the client only once the stored pairing is read, and names a new one after a re-pair.
    const follow = (): void => {
      attach(hostId, entry, connections.getExistingClient(hostId) ?? waiting)
    }
    entry.stopState = connections.subscribeHostState(hostId, (state) => {
      told = state
      follow()
      if (entry.client === waiting) {
        listeners.forEach((listener) => listener(waiting.getState()))
      }
    })
    // Passive: a list never redials a computer the user disconnected.
    connections.acquire(hostId, entry.acquisition, undefined, true)
    follow()
  }

  function closeComputer(hostId: string, entry: OpenComputer, unused = false): void {
    open.delete(hostId)
    entry.stopState()
    entry.stopClient()
    if (unused) {
      // The page let go of it, so nothing should keep a connection open, as on the built-in screens.
      connections.releaseAndCloseIfUnused(hostId, entry.acquisition)
    } else {
      connections.release(hostId, entry.acquisition)
    }
  }

  return {
    receive: ({ hostId, frame }) => {
      const entry = open.get(hostId)
      const type = frameType(frame)
      // A computer removed while the page has its bridge gets nothing more, not even rows on this phone.
      if (type === 'close' || (entry && !args.isPaired(hostId))) {
        if (entry) {
          closeComputer(hostId, entry, true)
        }
        return
      }
      if (entry) {
        if (type === 'ready') {
          entry.ready = frame
        }
        entry.host?.receive(frame)
        return
      }
      // The page may name only a computer this phone is paired with.
      if (type === 'ready' && args.isPaired(hostId)) {
        openComputer(hostId, frame)
      }
    },
    dispose: () => {
      for (const [hostId, entry] of open) {
        closeComputer(hostId, entry)
      }
    }
  }
}
