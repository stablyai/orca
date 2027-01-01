import { WslOrcadBridgeActivity, wslHostBridgeEvents } from '../orcad/wsl-orcad-bridge-activity'
import { isWslHostIdleStopped, waitForIdleStoppedOrcadExit } from './wsl-host-idle-stop'
import { listenWslOrcadStdioBridge } from '../orcad/wsl-orcad-stdio-bridge'
import { createWslOrcadPairingRecovery } from '../orcad/wsl-orcad-pairing-repair'
import {
  readSettledConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled
} from '../discovery/wsl-background-distro-gate'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { verifyOrcadPairingIdentity } from '../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { resolveEnvironmentPairingOffer } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { findWslHostDeployment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { createWslDistroHolder } from '../discovery/wsl-distro-holder'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { listWslHostDistros } from './wsl-host-distro-list'
import { resolveWslDistroName } from '../discovery/wsl-distro-registry-id'
import type {
  WslHostConnector,
  WslHostReachability
} from './connecting/wsl-host-connector-contract'
import { readWslDistroOrcadPublicKey } from './add-and-remove/wsl-host-ssh-orcad-conflict'
import { WslOrcadConnectionManager } from '../orcad/connection/wsl-orcad-connection'
import { connectWslHostLiveness } from './connecting/wsl-host-liveness-connect'
import type {
  WslOrcadConnection,
  WslOrcadConnectionDependencies
} from '../orcad/connection/wsl-orcad-connection-types'
import { defaultWslOrcadEnvironmentId, deployAndLaunchWslOrcad } from '../orcad/wsl-orcad-deploy'
import { followWslServerSelection } from '../orcad/wsl-orcad-bun-preparation'
import { createWslOrcadHostTransport } from '../orcad/wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from '../orcad/wsl-orcad-host-target'
import {
  decommissionWslHostOrcad,
  stopWslHostServer,
  wslHostRuntimeStopSteps,
  type WslHostRuntimeAccess
} from './add-and-remove/wsl-host-server-stop'
import { createWslOrcadLivenessSupervisor } from '../orcad/liveness/wsl-orcad-liveness-wiring'
import type { WslOrcadLivenessSupervisor } from '../orcad/liveness/wsl-orcad-liveness-supervisor'
import { confirmsRunning } from '../orcad/liveness/wsl-orcad-liveness-evidence'
import { requireConfirmedRunning } from '../orcad/connection/wsl-orcad-connection-errors'
import { whileBackgroundFenced } from '../orcad/connection/wsl-orcad-connect-stop-fence'
import { gateTransportOnBackgroundStops } from '../orcad/wsl-orcad-background-stop-fences'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { noteWslHostFailure } from './wsl-host-failure-note'
import { wslHostSwitchedOffRefusal } from './add-and-remove/wsl-host-add-admission'
import { wslHostServerStopReason } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'

function targetFor(distro: string): WslOrcadHostTarget {
  return { kind: 'wsl', id: defaultWslOrcadEnvironmentId(distro), distro, label: distro }
}

function transportFor(distro: string) {
  return createWslOrcadHostTransport({ target: targetFor(distro) })
}

type Reachability = WslHostReachability

export function createWslHostConnector(options: {
  userDataPath: string
  onChange: NonNullable<WslOrcadConnectionDependencies['onChange']>
  hasUserVisibleWork: (distro: string) => boolean | Promise<boolean>
  /** False once a distro's host is gone: nothing may be spawned for it again. */
  isKnownDistro: (distro: string) => boolean | Promise<boolean>
  runtime: WslHostRuntimeAccess
  /** The WSL hosts setting; with the bridge offline, off refuses every connect. */
  isEnabled: () => boolean
}): WslHostConnector {
  const { isEnabled } = options
  const refuseUnknown = (distro: string): Error =>
    new Error(`${distro} is no longer a WSL host; Orca will not start anything for it.`)
  // Assigned below; a holder exit or refused bridge cannot arrive before the first ensure.
  let supervisor: WslOrcadLivenessSupervisor | null = null
  const unguardedHolder = createWslDistroHolder({
    userDataPath: options.userDataPath,
    onHolderExit: (distro, exit) => supervisor?.noteHolderExit(distro, exit)
  })
  // Guard here because liveness recovery and deploy can bypass the service.
  const holder: WslDistroHolder = {
    ...unguardedHolder,
    ensureHeld: async (distro, ensureOptions) =>
      (await options.isKnownDistro(distro))
        ? unguardedHolder.ensureHeld(distro, ensureOptions)
        : Promise.reject(refuseUnknown(distro))
  }
  const pairingRecovery = createWslOrcadPairingRecovery(options.userDataPath)
  // The desktop's own bridged sockets double as the liveness watch; no bridge is held for it.
  const bridgeActivity = new WslOrcadBridgeActivity()
  const manager = new WslOrcadConnectionManager({
    holder,
    listen: (transport, listenOptions) =>
      listenWslOrcadStdioBridge(transport, {
        ...listenOptions,
        events: wslHostBridgeEvents(bridgeActivity, listenOptions),
        onRefused: (openedAt) => supervisor?.noteBridgeRefused(listenOptions.distro, openedAt)
      }),
    pairingRecovery,
    getPairingOffer: async (environmentId) =>
      (await findWslHostDeployment(options.userDataPath, environmentId))
        ? await resolveEnvironmentPairingOffer(options.userDataPath, environmentId)
        : null,
    recordedLocalPort: async (environmentId) =>
      (await findWslHostDeployment(options.userDataPath, environmentId))?.localPort ?? null,
    recordedDistroId: async (environmentId) =>
      (await findWslHostDeployment(options.userDataPath, environmentId))?.distroId ?? null,
    onChange: options.onChange,
    deployAndLaunch: async (distro, deployOptions) => {
      if (!(await options.isKnownDistro(distro))) {
        throw refuseUnknown(distro)
      }
      const launch = await deployAndLaunchWslOrcad(distro, deployOptions)
      if (launch.outcome === 'ready') {
        const id = deployOptions.environmentId ?? defaultWslOrcadEnvironmentId(distro)
        followWslServerSelection(distro, id).catch((error: unknown) =>
          console.warn(`[wsl] The Bun server for ${distro} was not prepared:`, error)
        )
      }
      return launch
    }
  })
  const liveness = createWslOrcadLivenessSupervisor({
    manager,
    bridgeActivity,
    holder,
    hasUserVisibleWork: options.hasUserVisibleWork
  })
  supervisor = liveness
  // Liveness connects in flight, per distro; a plain connect meanwhile joins rather than re-arms.
  const livenessConnects = new Map<
    string,
    { promise: Promise<WslOrcadConnection>; noBoot: boolean; intent: boolean }
  >()
  // Read right before a no-boot reconnect spawns anything in the distro; settled, since a
  // list taken while the distro stops still names it.
  const requireRunning = async (distro: string): Promise<boolean> =>
    requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro)
  // A ready client can outlive its distro by a moment; only a settled running read lets it skip
  // the cold check, which never dials a stopped distro. Reads the cache: no probe per call.
  const readyWhileRunning = async (distro: string, environmentId: string): Promise<boolean> =>
    Boolean(await options.runtime.isReady?.(environmentId)) &&
    wasWslDistroLastSeenRunningSettled(distro)
  const coldProbes = new Map<
    string,
    {
      connection: WslOrcadConnection | null
      pairingOffer: string | undefined
      result: Promise<Reachability>
    }
  >()
  const probe = async (
    distro: string,
    environmentId: string,
    connection: WslOrcadConnection | null
  ): Promise<Reachability> => {
    // Bridge dialing spawns wsl.exe; passive checks must first prove the distro runs.
    const running = await readSettledConfirmedRunningWslDistros(distro)
    if (running.status === 'unavailable') {
      return 'unavailable'
    }
    if (!confirmsRunning(running, wslDistroHolderKey(distro))) {
      return 'stopped'
    }
    if (!(await options.isKnownDistro(distro)) || manager.get(distro) !== connection) {
      return 'unreachable'
    }
    if ((await options.runtime.isReady?.(environmentId)) && manager.get(distro) === connection) {
      return 'available'
    }
    if (!connection) {
      return 'unreachable'
    }
    const offer = parsePairingCode(connection.pairingOffer)
    if (!offer) {
      return 'unreachable'
    }
    const identity = await verifyOrcadPairingIdentity(pairedRuntimeConnectionFromOffer(offer), {
      runtimeId: null
    })
    return identity.verdict === 'verified' && manager.get(distro) === connection
      ? 'available'
      : 'unreachable'
  }
  const coldReachability = (distro: string, environmentId: string): Promise<Reachability> => {
    const key = `${wslDistroHolderKey(distro)}\0${environmentId}`
    const connection = manager.get(distro)
    const pairingOffer = connection?.pairingOffer
    const pending = coldProbes.get(key)
    if (pending && pending.connection === connection && pending.pairingOffer === pairingOffer) {
      return pending.result
    }
    const result = probe(distro, environmentId, connection).finally(() => {
      if (coldProbes.get(key)?.result === result) {
        coldProbes.delete(key)
      }
    })
    coldProbes.set(key, { connection, pairingOffer, result })
    return result
  }
  return {
    listDistros: () => listWslHostDistros(),
    startForAdd: async (distro) => {
      await holder.ensureHeld(distro)
    },
    readOrcadPublicKey: (distro, noBoot) =>
      noBoot
        ? whileBackgroundFenced(distro, () =>
            readWslDistroOrcadPublicKey(
              gateTransportOnBackgroundStops(transportFor(distro), distro)
            )
          )
        : readWslDistroOrcadPublicKey(transportFor(distro)),
    connect: (distro, { noBoot, ...connectOptions } = {}) => {
      const options = noBoot ? { ...connectOptions, requireRunning } : connectOptions
      // Before the join below, which launches without liveness: every background launch is gated.
      const held = options.background ? liveness.heldLaunchRefusal(distro) : null
      if (held) {
        return Promise.reject(held)
      }
      const key = wslDistroHolderKey(distro)
      const pending = livenessConnects.get(key)
      // Why join: a second plain connect re-armed the liveness watch (an identity read and a watch
      // channel) and waited for it, which held a pane's first call about 1 s after ready. Never
      // join an Update/Force (its incumbent is on its way out) or, when booting, a no-boot one
      // (it may refuse, and nothing would arm).
      const ownConnect = Boolean(
        options.intent ||
        options.setAsideLeftovers ||
        options.freshPairing ||
        options.requireVerifiedIdentity
      )
      if (pending && !pending.intent && !ownConnect && (noBoot || !pending.noBoot)) {
        // While the pending connect waits out an idle-stopped orcad's exit, `get` still names the
        // fenced server and no bridge connect runs yet: share that connect's replacement.
        if (isWslHostIdleStopped(defaultWslOrcadEnvironmentId(distro))) {
          return pending.promise
        }
        // While the bridge connect runs, `get` names the server it replaces: wait for the new one.
        return manager.isConnecting(distro)
          ? manager.ensure(distro, options)
          : Promise.resolve(manager.get(distro) ?? manager.ensure(distro, options))
      }
      // Start, a due automation and a wake all wait out an idle-stopped orcad's exit (#46567).
      const connected = waitForIdleStoppedOrcadExit(defaultWslOrcadEnvironmentId(distro))
        .then(() => {
          // A connect in flight when the switch turned off must not arm a liveness watch after
          // the switch-off disconnect stopped this distro's.
          const switchedOff = wslHostSwitchedOffRefusal({ isEnabled })
          if (switchedOff) {
            throw noteWslHostFailure(new Error(switchedOff.message), 'switched_off')
          }
          return connectWslHostLiveness(liveness, distro, options, Boolean(noBoot))
        })
        .finally(() => {
          if (livenessConnects.get(key)?.promise === connected) {
            livenessConnects.delete(key)
          }
        })
      livenessConnects.set(key, {
        promise: connected,
        noBoot: Boolean(noBoot),
        intent: ownConnect
      })
      return connected
    },
    forgetPairingFailures: (environmentId) => pairingRecovery.repairs.forgetFailures(environmentId),
    forgetLaunchRefusal: (distro) => liveness.forgetLaunchRefusal(distro),
    get: (distro) => manager.get(distro),
    isReachable: async (distro, environmentId) =>
      (await readyWhileRunning(distro, environmentId)) ||
      (await coldReachability(distro, environmentId)) === 'available',
    isConnecting: (distro) =>
      livenessConnects.has(wslDistroHolderKey(distro)) || manager.isConnecting(distro),
    isSettling: (distro) => liveness.isSettling(distro),
    reachability: async (distro, environmentId) =>
      (await readyWhileRunning(distro, environmentId))
        ? 'available'
        : coldReachability(distro, environmentId),
    disconnect: (distro) => liveness.stop(distro),
    stopServer: async (distro, environmentId, stopOptions) => {
      const reachability = await coldReachability(distro, environmentId)
      if (reachability === 'unavailable') {
        return {
          stopped: false,
          ...wslHostServerStopReason('serviceUnconfirmed'),
          verdict: 'unverifiable'
        }
      }
      if (reachability === 'stopped') {
        return { stopped: true }
      }
      if (reachability === 'unreachable') {
        await liveness.connect(distro)
      }
      const target = targetFor(distro)
      return stopWslHostServer({
        ...wslHostRuntimeStopSteps(options.runtime, environmentId),
        refuseFirstFor: stopOptions?.toRestart ? 'restart' : 'remove',
        closeBridge: () => liveness.stop(distro),
        decommission: decommissionWslHostOrcad(
          target,
          createWslOrcadHostTransport({ target, outsideSetUp: true })
        )
      })
    },
    resolveDistroName: (distro, distroId) => resolveWslDistroName(distro, distroId),
    releaseHolder: async (distro) => {
      await holder.release(distro)
    },
    adoptHolders: async (isWanted) => {
      for (const { distro } of await holder.adoptHolders()) {
        if (!(await isWanted(distro))) {
          // Verified by pid, start time and command line; an unverifiable holder is kept.
          await holder.release(distro)
        }
      }
    },
    dispose: () => liveness.dispose()
  }
}
