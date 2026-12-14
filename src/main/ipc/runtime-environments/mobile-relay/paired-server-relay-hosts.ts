import { describePairedServerHosts } from '../../../../shared/remote-runtime/host-catalog/paired-server-hosts'
import {
  getPreferredPairingOffer,
  isWslHostRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  prepareManagedRuntimeRequest,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import type { WslHostPhoneReach } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import type { SshConnectionState } from '../../../../shared/remote-runtime/ssh/ssh-types'
import {
  getRegisteredSshState,
  listRegisteredSshTargets
} from '../../../ssh/targets/ssh-target-registry'
import { getRuntimeEnvironmentStatusSnapshots } from '../connections/runtime-environment-request-connections'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import { runtimeEnvironmentManualDisconnectCount } from '../connectivity/runtime-environment-manual-disconnect'
import { onRuntimeEnvironmentStatusPublished } from '../status/runtime-environment-status-owner'
import { watchRuntimeEnvironmentRegistry } from '../catalog/runtime-environment-preference'
import { watchRuntimeEnvironmentChanges } from './watch-runtime-environment-changes'
import { recipeVmServerState } from '../managed-orcad/runtime-environment-recipe-vm-wake'
import { RECIPE_VM_PHONE_OPEN_HOLD_MS } from '../../../../shared/remote-runtime/recipe-vm-wake'

/** A server this computer relays to, with its WSL host reach (null for any other server). */
export type RelayableEnvironment = {
  environment: KnownRuntimeEnvironment
  reach: WslHostPhoneReach | null
}

type StatusListener = Parameters<MobileDesktopRelayHosts['onStatusChanged']>[0]

/** The relay hosts every Orca computer has, desktop or headless: its saved servers, dialed with
 *  its own pairing. The desktop adds its WSL hosts, browser hosting and update policy on top. */
export type PairedServerRelayHosts = Pick<
  MobileDesktopRelayHosts,
  | 'list'
  | 'configuredIds'
  | 'resolve'
  | 'call'
  | 'serverStateForOpening'
  | 'userDisconnects'
  | 'onStatusChanged'
  | 'watchChanges'
> & {
  /** `onSeeded` runs once the registry watch has its first snapshot; writes before it are no event. */
  onCatalogChanged: (listener: () => void, options?: { onSeeded?: () => void }) => () => void
}

// Why: a WSL host is this desktop's own distro; a phone reaches it only while it already runs.
// A phone's open of a sleeping recipe VM is answered before the phone itself gives up.
const PHONE_CALL_PREPARATION: ManagedRuntimeCallPreparation = {
  wslStart: 'never',
  recipeVmHoldMs: RECIPE_VM_PHONE_OPEN_HOLD_MS
}

// Why: a phone never starts a WSL host, so a host not ready here says where it can be started.
function desktopWslHostFlags(reach: WslHostPhoneReach | null): {
  stoppedOnDesktop?: true
  unavailableOnDesktop?: true
} {
  if (reach === 'stopped') {
    return { stoppedOnDesktop: true }
  }
  return reach === 'unavailable' ? { unavailableOnDesktop: true } : {}
}

/** Relay requests use exact saved environment IDs; only `listRelayable` servers are reachable. */
export function createPairedServerRelayHosts(options: {
  userDataPath: string
  listRelayable: () => Promise<RelayableEnvironment[]>
  /** Point lookup of one listed server by its exact saved ID: no full registry read per call. */
  findRelayable: (environmentId: string) => Promise<RelayableEnvironment | undefined>
  /** Reach changes the saved list does not show, e.g. a WSL host stopping. */
  onReachChanged?: (listener: StatusListener) => () => void
}): PairedServerRelayHosts {
  const { userDataPath, listRelayable, findRelayable } = options
  // Its own watch: serve has no window, so the renderer catalog broadcast never runs there.
  const catalogChanges = sharedRegistryWatch(userDataPath)
  return {
    list: async () => {
      const relayable = await listRelayable()
      const environments = relayable.map(({ environment }) => environment)
      const environmentById = new Map(
        environments.map((environment) => [environment.id, environment])
      )
      const reachById = new Map(relayable.map(({ environment, reach }) => [environment.id, reach]))
      const statusByEnvironmentId = new Map<string, RuntimeEnvironmentStatus>()
      for (const snapshot of getRuntimeEnvironmentStatusSnapshots()) {
        const environment = environmentById.get(snapshot.environmentId)
        // Earlier pairings cannot establish the current server status.
        if (
          environment &&
          pairingRevision(environment) === snapshot.pairingRevision &&
          // A WSL host's last status counts only while the desktop holds it connected.
          (reachById.get(environment.id) ?? 'ready') === 'ready'
        ) {
          statusByEnvironmentId.set(environment.id, runtimeEnvironmentStatusFromSnapshot(snapshot))
        }
      }
      const sshTargets = listRegisteredSshTargets()
      const sshConnectionStates = new Map<string, SshConnectionState>()
      for (const target of sshTargets) {
        const state = getRegisteredSshState(target.id)
        if (state) {
          sshConnectionStates.set(target.id, state)
        }
      }
      return {
        sshTargetLabels: new Map(sshTargets.map((target) => [target.id, target.label])),
        sshConnectionStates,
        environments: environments.map((environment) => ({
          id: environment.id,
          name: environment.name,
          source: environment.source,
          orcadDeployment: environment.orcadDeployment,
          ...(isWslHostRuntimeEnvironment(environment)
            ? { wslDistro: environment.orcadDeployment.distro }
            : {}),
          pairingRevision: pairingRevision(environment),
          runtimeId: environment.runtimeId,
          ...(environment.pairedDeviceId ? { pairedDeviceId: environment.pairedDeviceId } : {}),
          ...desktopWslHostFlags(reachById.get(environment.id) ?? null)
        })),
        statusByEnvironmentId
      }
    },
    configuredIds: async () =>
      (await listEnvironments(userDataPath)).map((environment) => environment.id),
    resolve: async (environmentId, openingMethod, signal) => {
      if (!(await findRelayable(environmentId))) {
        return null
      }
      const prepared = await prepareManagedRuntimeRequest(
        userDataPath,
        environmentId,
        PHONE_CALL_PREPARATION,
        openingMethod,
        signal
      )
      const { environment } = prepared
      // Preparation resolves by selector, which also matches names: a server removed meanwhile
      // must not be answered by another one named like its id.
      if (prepared.before.id !== environmentId || environment.id !== environmentId) {
        return null
      }
      return {
        environmentId,
        fence: relayHostFence(environment),
        pairingRevision: pairingRevision(environment),
        ...(prepared.wokenPairingRevision === pairingRevision(environment)
          ? { wokenByOpening: true as const }
          : {}),
        pairing: getPreferredPairingOffer(environment)
      }
    },
    call: (host, method, params, callOptions) =>
      callRuntimeEnvironment(
        userDataPath,
        host.environmentId,
        method,
        params,
        callOptions?.timeoutMs,
        callOptions?.expected?.pairingRevision,
        undefined,
        {
          preparation: PHONE_CALL_PREPARATION,
          ...(callOptions?.signal ? { signal: callOptions.signal } : {}),
          ...(callOptions?.expected?.runtimeId
            ? { expectedEnvironmentRuntimeId: callOptions.expected.runtimeId }
            : {})
        }
      ),
    serverStateForOpening: async (environmentId) =>
      await recipeVmServerState(userDataPath, environmentId),
    userDisconnects: runtimeEnvironmentManualDisconnectCount,
    onStatusChanged: (listener) => {
      const stopStatus = onRuntimeEnvironmentStatusPublished((snapshot) => {
        const health = describePairedServerHosts({
          environments: [{ id: snapshot.environmentId }],
          statusByEnvironmentId: new Map([
            [snapshot.environmentId, runtimeEnvironmentStatusFromSnapshot(snapshot)]
          ]),
          sshTargetLabels: new Map(),
          sshConnectionStates: new Map(),
          hostLabelOverrides: new Map()
        })[0]?.health
        listener({ environmentId: snapshot.environmentId, inContact: health === 'available' })
      })
      const stopReach = options.onReachChanged?.(listener)
      return () => {
        stopStatus()
        stopReach?.()
      }
    },
    onCatalogChanged: catalogChanges.subscribe,
    watchChanges: async (host, expected, callbacks) =>
      await watchRuntimeEnvironmentChanges({
        userDataPath,
        environmentId: host.environmentId,
        expected,
        preparation: PHONE_CALL_PREPARATION,
        findEnvironment: async () => {
          const entry = await findRelayable(host.environmentId)
          return entry
            ? {
                pairingRevision: pairingRevision(entry.environment),
                runtimeId: entry.environment.runtimeId
              }
            : undefined
        },
        callbacks
      })
  }
}

export function pairingRevision(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

function relayHostFence(environment: KnownRuntimeEnvironment): string {
  return `${pairingRevision(environment)}\0${environment.runtimeId}`
}

/** One registry watch for every relay listener, open while any is subscribed. */
function sharedRegistryWatch(userDataPath: string): {
  subscribe: PairedServerRelayHosts['onCatalogChanged']
} {
  const listeners = new Set<{ listener: () => void }>()
  const seedListeners = new Set<() => void>()
  let seeded = false
  let stopWatch: (() => void) | null = null
  return {
    subscribe: (listener, options) => {
      const entry = { listener }
      listeners.add(entry)
      const onSeeded = options?.onSeeded
      if (onSeeded && seeded) {
        queueMicrotask(onSeeded)
      } else if (onSeeded) {
        seedListeners.add(onSeeded)
      }
      stopWatch ??= watchRuntimeEnvironmentRegistry(
        userDataPath,
        () => {
          for (const subscriber of listeners) {
            // Each listener had its own watch before; one failing must not starve the rest.
            try {
              subscriber.listener()
            } catch (error) {
              console.warn('[runtime-environments] Phone server list listener failed:', error)
            }
          }
        },
        'Phone server list',
        {
          deferInitialBind: true,
          onSeeded: () => {
            seeded = true
            for (const seededListener of seedListeners) {
              seedListeners.delete(seededListener)
              seededListener()
            }
          }
        }
      )
      return () => {
        listeners.delete(entry)
        if (onSeeded) {
          seedListeners.delete(onSeeded)
        }
        if (listeners.size === 0) {
          stopWatch?.()
          stopWatch = null
          seeded = false
        }
      }
    }
  }
}
