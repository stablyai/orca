import { randomSecureBytes } from '../../platform/random-secure-bytes'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { ForegroundNudgeReason } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { connect } from '../rpc/direct-rpc-connect'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import { MobileDirectFallback } from './mobile-direct-fallback'
import { connectMobileRelayRpcSession } from '../relay/mobile-relay-rpc-session'
import { resolveRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import {
  readMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle
} from '../../host-credentials/mobile-relay-credential-bundle'
import { setRelayRouting } from '../../host-catalog/host-store'
import { isLocalNetworkEndpoint, pairedRemotePath } from '../hosts/host-direct-routes'
import { rememberGatewayLanEndpoint } from '../../host-catalog/host-direct-endpoint-persistence'
import {
  setHostReachesOffLan,
  setHostUsesRelay
} from '../../host-descriptors/direct-pairing-installations'
import {
  lastGoodPathWasDirectHere,
  readLocalNetworkFingerprint,
  recordHostGoodPath
} from './host-path-memory'
import { upgradeDirectMobileRelay } from '../relay/mobile-relay-direct-upgrade'
import { directPathForEndpoint } from '../relay/mobile-direct-endpoint-probe'
import { directProbeTimeoutMsForEndpoint } from '../relay/mobile-direct-return-probe'
import { MobileRelayDirectUpgradeController } from '../relay/mobile-relay-direct-upgrade-controller'
import { defaultCancelTimer, defaultScheduleTimer } from '../../platform/timer-scheduler'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import { skipsDirectEndpoint } from './undialable-direct-endpoint'
import {
  createHostDirectEndpointFollower,
  type HostDirectEndpointFollower
} from './host-direct-endpoint-follower'
import { prepareMobileDeviceKeyAuthSession } from '../encryption/mobile-device-key-auth-session'

type EndpointLifecycle = {
  setForeground(foreground: boolean, fromBackground?: boolean): void
  setHeld?(held: boolean): void
  demand?(): void
  nudge(reason: ForegroundNudgeReason): void
  stop(): void
}

type EndpointOwner = EndpointLifecycle & {
  start(): Promise<void>
}

export function startMobileEndpointLifecycle(
  logical: StableLogicalRpcClient,
  initialHost: HostProfile,
  onLog: ConnectionLogSink
): EndpointLifecycle {
  let stopped = false
  let foreground = true
  let held = true
  let owner: EndpointOwner
  const openDirect = (endpoint: string) => openHostDirect(initialHost, endpoint, onLog)
  const remotePath = pairedRemotePath(initialHost)
  const fallback = remotePath
    ? new MobileDirectFallback(
        logical,
        initialHost.gatewayLanEndpoint ?? null,
        () => directEndpoints.directEndpoint(),
        openDirect,
        remotePath
      )
    : undefined
  const directEndpoints: HostDirectEndpointFollower = createHostDirectEndpointFollower({
    client: logical,
    hostId: initialHost.id,
    saved: initialHost,
    openDirect,
    isForeground: () => foreground,
    onRelay: () => logical.getActivePath() === 'relay',
    onAdvertisedEndpoints: fallback
      ? (endpoints) => {
          if (fallback.updateLanEndpoints(endpoints) && owner instanceof MobileEndpointSupervisor) {
            owner.onDirectEndpointsChanged()
          }
        }
      : undefined,
    now: Date.now
  })
  const onConnected = () => {
    if (fallback && logical.getActivePath() === 'lan') {
      const endpoint = logical.getActiveEndpoint?.()
      if (endpoint) {
        const host = { ...initialHost, endpoint: directEndpoints.directEndpoint() }
        void rememberGatewayLanEndpoint(host, endpoint).catch(() => {})
      }
    }
    directEndpoints.onConnected()
  }
  const unsubscribeDirectEndpoints = logical.onStateChange((state) => {
    if (state === 'connected') {
      onConnected()
    }
  })

  const supervisorFor = (relay: MobileRelayEndpoint) =>
    createSupervisor(logical, initialHost, directEndpoints, fallback, relay, onLog)

  const startSupervisor = async (relay: MobileRelayEndpoint): Promise<void> => {
    if (stopped) {
      return
    }
    const supervisor = supervisorFor(relay)
    owner.stop()
    owner = supervisor
    // Upgraded to Relay in place: this host now reaches off its network.
    setHostReachesOffLan(initialHost.id, true)
    setHostUsesRelay(initialHost.id, true)
    supervisor.setForeground(foreground)
    supervisor.setHeld(held)
    await supervisor.start()
  }

  if (initialHost.relay) {
    owner = supervisorFor(initialHost.relay)
    void owner.start()
  } else {
    owner = new MobileRelayDirectUpgradeController(logical, initialHost, {
      upgrade: (client, host) =>
        upgradeDirectMobileRelay({
          client,
          host,
          dependencies: { randomBytes: randomSecureBytes }
        }),
      onUpgraded: ({ relay }) => startSupervisor(relay)
    })
    void owner.start()
  }
  if (fallback && logical.getState() === 'connected') {
    onConnected()
  }

  return {
    setForeground(next, fromBackground) {
      const resumed = !foreground && next
      foreground = next
      fallback?.setForeground(next)
      if (!next) {
        directEndpoints.cancel()
      } else if (resumed && fallback) {
        directEndpoints.refresh()
      }
      owner.setForeground(next, fromBackground)
    },
    demand() {
      owner.demand?.()
    },
    setHeld(next) {
      held = next
      fallback?.setHeld(next)
      owner.setHeld?.(next)
    },
    nudge(reason) {
      // Why: a focus nudge can precede the AppState listener; keep the closure in
      // sync or a later supervisor swap would start with a stale background flag.
      if (reason !== 'network-change') {
        foreground = true
        fallback?.setForeground(true)
        directEndpoints.refresh()
      } else if (foreground && fallback && owner instanceof MobileRelayDirectUpgradeController) {
        directEndpoints.refresh()
        fallback.onNetworkHint()
      }
      owner.nudge(reason)
    },
    stop() {
      stopped = true
      unsubscribeDirectEndpoints()
      directEndpoints.stop()
      fallback?.stop()
      owner.stop()
    }
  }
}

export function openHostDirect(
  host: HostProfile,
  endpoint: string,
  onLog: ConnectionLogSink,
  previouslyConnected?: boolean
) {
  const remotePath = pairedRemotePath(host)
  return connect(endpoint, host.deviceToken, host.publicKeyB64, {
    discoveredLan: remotePath !== null && isLocalNetworkEndpoint(endpoint),
    onLog:
      endpoint === host.endpoint && remotePath === 'fallback'
        ? (entry) => onLog({ ...entry, path: 'fallback' })
        : onLog,
    hostId: host.id,
    previouslyConnected,
    prepareDeviceKeyAuth: (allowDeviceKey) =>
      prepareMobileDeviceKeyAuthSession({
        hostId: host.id,
        allowDeviceKey,
        deviceToken: host.deviceToken
      })
  })
}

function createSupervisor(
  logical: StableLogicalRpcClient,
  host: HostProfile,
  directEndpoints: HostDirectEndpointFollower,
  directFallback: MobileDirectFallback | undefined,
  relay: MobileRelayEndpoint,
  onLog: ConnectionLogSink
): MobileEndpointSupervisor {
  return new MobileEndpointSupervisor(logical, host.id, relay, {
    directFallback,
    openDirect: () => openHostDirect(host, directEndpoints.directEndpoint(), onLog),
    // Getters: each return probe reads the saved endpoint, which follows a moved desktop.
    get directPath() {
      return directPathForEndpoint(directEndpoints.directEndpoint())
    },
    get directProbeTimeoutMs() {
      return directProbeTimeoutMsForEndpoint(directEndpoints.directEndpoint())
    },
    get directUnavailable() {
      return (
        !directFallback &&
        skipsDirectEndpoint({ ...host, endpoint: directEndpoints.directEndpoint() })
      )
    },
    openRelay: (relay, credential, confirmReqId, onHostCloseReason) =>
      connectMobileRelayRpcSession({
        relay,
        resumeToken: credential.token,
        resumeCredentialVersion: credential.version,
        resumeConfirmReqId: confirmReqId,
        deviceToken: host.deviceToken,
        desktopPublicKeyB64: host.publicKeyB64,
        onHostCloseReason,
        onLog,
        hostId: host.id,
        prepareDeviceKeyAuth: (allowDeviceKey) =>
          prepareMobileDeviceKeyAuthSession({
            hostId: host.id,
            allowDeviceKey,
            deviceToken: host.deviceToken
          })
      }),
    resolveRelay: resolveRelayEndpoint,
    readBundle: readMobileRelayCredentialBundle,
    writeBundle: writeMobileRelayCredentialBundle,
    setRelayRouting,
    lastGoodPathWasDirectHere,
    recordGoodPath: recordHostGoodPath,
    readLocalNetwork: readLocalNetworkFingerprint,
    // Only a real move: iOS and Android repeat network-change nudges on an unchanged network.
    onNetworkMoved: () => directEndpoints.onNetworkMoved(),
    onLog,
    now: Date.now,
    randomBytes: randomSecureBytes,
    setTimer: defaultScheduleTimer,
    clearTimer: defaultCancelTimer
  })
}
