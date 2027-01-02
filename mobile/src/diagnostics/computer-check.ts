import { isTailscaleEndpoint } from '#shared/remote-runtime/remote-runtime-tailscale-hint'
import type { HostProfile } from '../host-catalog/host-profile'
import type { Translate } from '../i18n/mobile-i18n'
import { directRouteFor, readTailscale, watchDirectRoute } from '../tailscale/tailscale'
import {
  classifyConnection,
  isConnectionDialing,
  isConnectionOutage,
  verdictLabelBesideName,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HostClientAcquisition } from '../transport/connection/host-client-acquisition-registry'
import { mobileConnectionPathLabel } from '../transport/connection/mobile-connection-path-label'
import type { RpcClientContextValue } from '../transport/connection/rpc-client-context-contract'
import { unreachableHostDetail } from './host-reachability'

// A fresh dial gets this long before a failure is believed, and as long again while it has no answer yet.
const DIAL_MS = 4_000

export type CheckOutcome = {
  status: 'pass' | 'fail' | 'warn'
  detail: string
  /** What to do about it. */
  nextStep?: string
  /** It answered through the internet, not on this network. */
  overInternet?: boolean
}

/** Connects the way the app itself does, over every path it has, and says how that went. */
export async function checkComputer(
  clients: RpcClientContextValue,
  host: HostProfile,
  signal: AbortSignal,
  t: Translate
): Promise<CheckOutcome> {
  const { id } = host
  if (clients.isUserDisconnected(id)) {
    return { status: 'warn', detail: t('connection.connectionHealth.disconnected', 'Disconnected') }
  }
  const openedHere = clients.getKnownState(id) === null
  const acquisition: HostClientAcquisition = {}
  clients.acquire(id, acquisition, undefined, true)
  let routeChanged = false
  const stopWatching = watchDirectRoute(host.endpoint, host.publicKeyB64, () => {
    routeChanged = true
  })
  try {
    if (!isUpOrDialing(clients.getState(id))) {
      void clients.forceReconnect(id)
    }
    await connectedWithin(clients, id, DIAL_MS, signal)
    let verdict = readVerdict(clients, host, t)
    if (isConnectionDialing(verdict)) {
      await connectedWithin(clients, id, DIAL_MS, signal)
      verdict = readVerdict(clients, host, t)
    }
    const path = clients.getActivePath(id)
    return clients.getState(id) === 'connected'
      ? {
          status: 'pass',
          detail: [verdict.label, mobileConnectionPathLabel(path, t)].join(' · '),
          overInternet: path === 'relay'
        }
      : { status: 'fail', ...explainFailure(host, verdict, t, routeChanged) }
  } finally {
    stopWatching?.()
    if (openedHere) {
      clients.releaseAndCloseIfUnused(id, acquisition)
    } else {
      clients.release(id, acquisition)
    }
  }
}

function isUpOrDialing(state: ConnectionState): boolean {
  return state === 'connected' || state === 'connecting' || state === 'handshaking'
}

function connectedWithin(
  clients: RpcClientContextValue,
  hostId: string,
  ms: number,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      unsubscribe()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const finishOnceConnected = () => {
      if (signal.aborted || clients.getState(hostId) === 'connected') {
        finish()
      }
    }
    const timer = setTimeout(finish, ms)
    const unsubscribe = clients.subscribeHostState(hostId, finishOnceConnected)
    signal.addEventListener('abort', finish)
    finishOnceConnected()
  })
}

function readVerdict(
  clients: RpcClientContextValue,
  host: HostProfile,
  t: Translate
): ConnectionVerdict {
  const { id, name, endpoint } = host
  return classifyConnection(
    {
      state: clients.getState(id),
      reconnectAttempts: clients.getReconnectAttempt(id),
      lastConnectedAt: clients.getLastConnectedAt(id),
      pendingPath: clients.getPendingPath(id),
      pairingRejected: clients.isPairingRejected(id),
      relayHostReachability: clients.getRelayHostReachability(id),
      endpoint,
      hostName: name
    },
    t
  )
}

function explainFailure(
  host: HostProfile,
  verdict: ConnectionVerdict,
  t: Translate,
  routeChanged: boolean
): Pick<CheckOutcome, 'detail' | 'nextStep'> {
  if (verdict.kind === 'auth-failed') {
    return { detail: verdict.label }
  }
  if (isConnectionOutage(verdict) && verdict.relay) {
    return { detail: verdictLabelBesideName(verdict, t), nextStep: verdict.detail }
  }
  const checkAwake = t(
    'worktree.hostWorkspaceListStates.checkHost',
    'Check that your computer is awake and Orca is running'
  )
  if (host.relay) {
    return {
      detail: t('connection.connectionHealth.connectFailed', "Can't connect"),
      nextStep: checkAwake
    }
  }
  if (routeChanged) {
    return {
      detail: t(
        'diagnostics.hostReachability.routeChanged',
        'Network changed during the check. Run it again.'
      )
    }
  }
  const route = directRouteFor(host.endpoint, host.publicKeyB64)
  if (route === 'unavailable') {
    return {
      detail: t(
        'diagnostics.hostReachability.routesUnavailable',
        'Couldn’t read Tailscale settings. Retry in Settings → Tailscale.'
      )
    }
  }
  if (route === 'embedded' && readTailscale().state !== 'connected') {
    return {
      detail: t(
        'diagnostics.hostReachability.nodeUnavailable',
        'Built-in Tailscale is unavailable. Check Settings → Tailscale.'
      )
    }
  }
  return {
    detail: unreachableHostDetail(host.endpoint),
    nextStep: isTailscaleEndpoint(host.endpoint)
      ? checkAwake
      : [
          checkAwake,
          t(
            'home.screen.sameNetworkOnly',
            'Connects on the same Wi-Fi or Tailscale. To connect from anywhere, sign in to Orca on your computer and pair again.'
          )
        ].join('\n')
  }
}
