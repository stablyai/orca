import { AppState, Platform } from 'react-native'
import { setKeptBotsRevoked } from '../../bots/hosts/kept-server-bot-listings'
import { processDeviceStore } from '../../device-store/device-store'
import { connect } from '../rpc/direct-rpc-connect'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { HostProfile } from '../../host-catalog/host-profile'
import { pairedRemotePath, pairingReachesOffLan } from '../hosts/host-direct-routes'
import { directPathForEndpoint } from '../relay/mobile-direct-endpoint-probe'
import { openHostDirect, startMobileEndpointLifecycle } from './mobile-endpoint-lifecycle'
import { watchHostRevocation } from './host-revocation-watch'
import {
  setHostPairingRefused,
  setHostReachesOffLan,
  setHostUsesRelay
} from '../../host-descriptors/direct-pairing-installations'
import { clearPersistedHostInstallation } from '../../host-descriptors/host-descriptor-persistence'
import { createUndialableDirectClient, skipsDirectEndpoint } from './undialable-direct-endpoint'
import { readvertiseOnPageChange } from './mobile-runtime-capability-negotiation'
import { watchHostDeviceKeyMigration } from '../../pairing/mobile-host-device-key-migration'

export function openHostLogicalClient(
  host: HostProfile,
  onLog: ConnectionLogSink,
  options?: { previouslyConnected?: boolean }
): RpcClient {
  // Keep app-visible RPC/subscription identity stable while replacing physical sockets.
  // Web runs no relay supervisor, so it must keep dialing whatever endpoint it has.
  if (Platform.OS === 'web') {
    return createStableLogicalRpcClient(
      connect(host.endpoint, host.deviceToken, host.publicKeyB64, {
        onLog,
        hostId: host.id,
        previouslyConnected: options?.previouslyConnected
      }),
      directPathForEndpoint(host.endpoint)
    )
  }

  const remotePath = pairedRemotePath(host)
  const endpoint = (remotePath && host.gatewayLanEndpoint) ?? host.endpoint
  const logical = createStableLogicalRpcClient(
    skipsDirectEndpoint({ endpoint, relay: host.relay })
      ? createUndialableDirectClient()
      : openHostDirect(host, endpoint, onLog, options?.previouslyConnected),
    endpoint === host.endpoint && remotePath ? remotePath : directPathForEndpoint(endpoint)
  )
  setHostReachesOffLan(host.id, pairingReachesOffLan(host, remotePath))
  setHostUsesRelay(host.id, host.relay !== undefined)
  const endpointLifecycle = startMobileEndpointLifecycle(logical, host, onLog)
  let wasBackgrounded = AppState.currentState === 'background'
  endpointLifecycle.setForeground(AppState.currentState === 'active', false)
  const appStateSubscription = AppState.addEventListener('change', (state) => {
    if (state === 'background') {
      wasBackgrounded = true
    }
    const active = state === 'active'
    const fromBackground = active && wasBackgrounded
    if (active) {
      wasBackgrounded = false
    }
    endpointLifecycle.setForeground(active, fromBackground)
  })
  // A definite revocation (K6): cached screens go at once and stay gone until the desktop accepts this
  // phone again; drafts stay until the host is removed.
  const stopPageCapabilities = readvertiseOnPageChange(host.id, logical)
  const stopDeviceKeyMigration = watchHostDeviceKeyMigration(host.id, logical)
  const stopRevocationWipe = watchHostRevocation(logical, (revoked) => {
    const store = processDeviceStore()
    store.fenceHostCache(host.id, revoked)
    setKeptBotsRevoked(host.id, revoked)
    setHostPairingRefused(host.id, revoked)
    if (revoked) {
      void clearPersistedHostInstallation(host.id)
      void store.wipeHost(host.id, ['cache']).catch(() => undefined)
    }
  })
  const closeLogical = logical.close
  logical.close = () => {
    stopRevocationWipe()
    stopDeviceKeyMigration()
    stopPageCapabilities()
    appStateSubscription.remove()
    endpointLifecycle.stop()
    closeLogical()
  }
  logical.setHeld = (held) => endpointLifecycle.setHeld?.(held)
  logical.notifyDemand = () => endpointLifecycle.demand?.()
  const notifyLogicalForeground = logical.notifyForeground
  logical.notifyForeground = (reason = 'focus') => {
    // Foreground nudges probe/replace; re-entering setForeground would suspend healthy relays.
    endpointLifecycle.nudge(reason)
    notifyLogicalForeground(reason)
  }
  return logical
}
