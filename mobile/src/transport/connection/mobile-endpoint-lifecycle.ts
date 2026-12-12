import * as ExpoCrypto from 'expo-crypto'
import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import type { MobileHostRoutes } from './mobile-host-routes'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { ForegroundNudgeReason } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { connect } from '../rpc/direct-rpc-connect'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import { connectMobileRelayRpcSession } from '../relay/mobile-relay-rpc-session'
import { resolveRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import {
  readMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle
} from '../../host-credentials/mobile-relay-credential-bundle'
import { setRelayRouting } from '../../host-catalog/host-store'
import { setHostReachesOffLan } from '../../host-descriptors/direct-pairing-installations'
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
  onLog: ConnectionLogSink,
  routes?: MobileHostRoutes
): EndpointLifecycle {
  let stopped = false
  let foreground = true
  let held = true
  let owner: EndpointOwner
  let supervised = !!initialHost.relay
  const updateReachability = (): void => {
    setHostReachesOffLan(
      initialHost.id,
      routes?.reachesOffLan(supervised) ?? (supervised || isTailscaleEndpoint(initialHost.endpoint))
    )
  }
  updateReachability()
  const unsubscribeReachability = logical.directRoutes?.subscribe(updateReachability)
  let currentNetwork: string | null | undefined
  let read = 0
  const checkNetwork = (): void => {
    const ticket = ++read
    void readLocalNetworkFingerprint()
      .then((network) => {
        if (
          !stopped &&
          !supervised &&
          foreground &&
          ticket === read &&
          network !== currentNetwork
        ) {
          currentNetwork = network
          routes?.onNetworkMoved()
        }
      })
      .catch(() => {})
  }
  // The desktop may move its direct address mid-session; the saved endpoint follows once the new one answers.
  const directEndpoints =
    routes ??
    createHostDirectEndpointFollower({
      client: logical,
      hostId: initialHost.id,
      saved: initialHost,
      openDirect: (endpoint) => openHostDirect(initialHost, endpoint, onLog),
      isForeground: () => foreground,
      onRelay: () => logical.getActivePath() === 'relay',
      now: Date.now
    })
  const unsubscribeDirectEndpoints = logical.onStateChange((state) => {
    if (state === 'connected') {
      directEndpoints.onConnected()
    } else if (state === 'reconnecting' || state === 'disconnected' || state === 'auth-failed') {
      routes?.controller.disconnected()
    }
  })

  const startSupervisor = async (relay: MobileRelayEndpoint): Promise<void> => {
    if (stopped) {
      return
    }
    supervised = true
    const supervisor = createSupervisor(logical, initialHost, directEndpoints, relay, onLog, routes)
    owner.stop()
    owner = supervisor
    updateReachability()
    supervisor.setForeground(foreground)
    supervisor.setHeld(held)
    await supervisor.start()
  }

  if (initialHost.relay) {
    owner = createSupervisor(
      logical,
      initialHost,
      directEndpoints,
      initialHost.relay,
      onLog,
      routes
    )
    void owner.start()
  } else {
    owner = new MobileRelayDirectUpgradeController(logical, initialHost, {
      upgrade: (client, host) =>
        upgradeDirectMobileRelay({
          client,
          host,
          dependencies: { randomBytes: ExpoCrypto.getRandomBytes }
        }),
      onUpgraded: ({ relay }) => startSupervisor(relay)
    })
    void owner.start()
  }

  return {
    setForeground(next, fromBackground) {
      foreground = next
      routes?.setForeground(next, fromBackground)
      if (!next) {
        directEndpoints.cancel()
      }
      owner.setForeground(next, fromBackground)
    },
    demand() {
      owner.demand?.()
    },
    setHeld(next) {
      held = next
      owner.setHeld?.(next)
    },
    nudge(reason) {
      // Why: a focus nudge can precede the AppState listener; keep the closure in
      // sync or a later supervisor swap would start with a stale background flag.
      if (reason !== 'network-change') {
        foreground = true
        routes?.setForeground(true)
        directEndpoints.refresh()
      } else if (routes && !supervised && foreground) {
        checkNetwork()
      }
      owner.nudge(reason)
    },
    stop() {
      stopped = true
      unsubscribeReachability?.()
      unsubscribeDirectEndpoints()
      directEndpoints.stop()
      owner.stop()
    }
  }
}

function openHostDirect(host: HostProfile, endpoint: string, onLog: ConnectionLogSink) {
  return connect(endpoint, host.deviceToken, host.publicKeyB64, {
    onLog,
    hostId: host.id,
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
  relay: MobileRelayEndpoint,
  onLog: ConnectionLogSink,
  routes?: MobileHostRoutes
): MobileEndpointSupervisor {
  return new MobileEndpointSupervisor(logical, host.id, relay, {
    openDirect: () => openHostDirect(host, directEndpoints.directEndpoint(), onLog),
    openDirectRoutes: routes?.returnFromRelay,
    // Getters: each return probe reads the saved endpoint, which follows a moved desktop.
    get directPath() {
      return directPathForEndpoint(directEndpoints.directEndpoint())
    },
    get directProbeTimeoutMs() {
      return directProbeTimeoutMsForEndpoint(directEndpoints.directEndpoint())
    },
    get directUnavailable() {
      return skipsDirectEndpoint({ ...host, endpoint: directEndpoints.directEndpoint() })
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
    randomBytes: ExpoCrypto.getRandomBytes,
    setTimer: defaultScheduleTimer,
    clearTimer: defaultCancelTimer
  })
}
