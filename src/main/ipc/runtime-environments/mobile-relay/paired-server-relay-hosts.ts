import * as recipeVmAsleep from '../../../ephemeral-vm/recipe-vm-asleep'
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
import { readSavedRuntimeEnvironmentIds } from '../catalog/runtime-environment-saved-ids'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  prepareManagedRuntimeRequest,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import type { WslHostPhoneReach } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import { isWslHostIdleStopped } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import type { RelayableEnvironmentEntry } from './relayable-runtime-environments'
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
import { withExactEnvironmentLookups } from '../../../../shared/remote-runtime/host-store/runtime-environment-exact-lookups'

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
  | 'onVmStateChanged'
  | 'watchChanges'
> & {
  /** `onSeeded` runs once the registry watch has its first snapshot; writes before it are no event. */
  onCatalogChanged: (listener: () => void, options?: { onSeeded?: () => void }) => () => void
}

// Why: a WSL host is this desktop's own distro; a phone reaches it only while it already runs.
// A phone's open of a sleeping recipe VM is answered before the phone itself gives up.
// Relayed by exact saved id: a server merely named like a removed one's id is never reached for it.
const PHONE_CALL_PREPARATION: ManagedRuntimeCallPreparation = {
  wslStart: 'never',
  recipeVmHoldMs: RECIPE_VM_PHONE_OPEN_HOLD_MS,
  exactId: true
}
// A paired client's poll (its catalog load, status sync): never a wake of an idle-stopped host.
const PHONE_BACKGROUND_PREPARATION: ManagedRuntimeCallPreparation = {
  ...PHONE_CALL_PREPARATION,
  background: true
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
  listRelayable: () => Promise<RelayableEnvironmentEntry[]>
  /** Point lookup of one listed server by its exact saved ID: no full registry read per call. */
  findRelayable: (environmentId: string) => Promise<RelayableEnvironmentEntry | undefined>
  /** Reach changes the saved list does not show, e.g. a WSL host stopping. */
  onReachChanged?: (listener: StatusListener) => () => void
}): PairedServerRelayHosts {
  const { userDataPath, listRelayable, findRelayable } = options
  const hosts: PairedServerRelayHosts = {
    list: async () => {
      const relayable = await listRelayable()
      const relayableById = new Map<string, RelayableEnvironmentEntry>()
      for (const entry of relayable) {
        relayableById.set(entry.environment.id, entry)
      }
      const statusByEnvironmentId = new Map<string, RuntimeEnvironmentStatus>()
      for (const snapshot of getRuntimeEnvironmentStatusSnapshots()) {
        const entry = relayableById.get(snapshot.environmentId)
        // Earlier pairings cannot establish the current server status.
        if (
          entry &&
          pairingRevision(entry.environment) === snapshot.pairingRevision &&
          // A WSL host's last status counts only while the desktop holds it connected.
          (entry.reach ?? 'ready') === 'ready'
        ) {
          statusByEnvironmentId.set(
            entry.environment.id,
            runtimeEnvironmentStatusFromSnapshot(snapshot)
          )
        }
      }
      const sshTargetLabels = new Map<string, string>()
      const sshConnectionStates = new Map<string, SshConnectionState>()
      for (const target of listRegisteredSshTargets()) {
        sshTargetLabels.set(target.id, target.label)
        const state = getRegisteredSshState(target.id)
        if (state) {
          sshConnectionStates.set(target.id, state)
        }
      }
      const ephemeralVmHosts = await recipeVmAsleep.ephemeralVmHostLifecyclesFor(
        userDataPath,
        relayable.map((entry) => entry.environment)
      )
      return {
        sshTargetLabels,
        sshConnectionStates,
        environments: relayable.map(({ environment }) => ({
          id: environment.id,
          name: environment.name,
          source: environment.source,
          orcadDeployment: environment.orcadDeployment,
          ...(isWslHostRuntimeEnvironment(environment)
            ? {
                wslDistro: environment.orcadDeployment.distro,
                // Listed ready, as a phone's own call may wake it; clients follow it only awake.
                ...(isWslHostIdleStopped(environment.id) ? { idleOnDesktop: true as const } : {})
              }
            : {}),
          pairingRevision: pairingRevision(environment),
          runtimeId: environment.runtimeId,
          ...(environment.pairedDeviceId ? { pairedDeviceId: environment.pairedDeviceId } : {}),
          ...(environment.installationId ? { installationId: environment.installationId } : {}),
          ...desktopWslHostFlags(relayableById.get(environment.id)?.reach ?? null)
        })),
        statusByEnvironmentId,
        ...(ephemeralVmHosts?.length ? { ephemeralVmHosts } : {})
      }
    },
    // Why: the caller forgets servers this omits, and with them its reminder to drop the phones they
    // hold. A record that is unreadable or hidden is still saved, and a registry that can't be read
    // proves no removal, so this rejects rather than answer short.
    configuredIds: async () => {
      const saved = await readSavedRuntimeEnvironmentIds(userDataPath)
      if (!saved) {
        throw new Error('Could not prove which saved servers were removed')
      }
      return [...saved]
    },
    resolve: async (environmentId, openingMethod, signal, openingBackground, audience) => {
      if (!(await findRelayable(environmentId))) {
        return null
      }
      const idleBefore = isWslHostIdleStopped(environmentId)
      const prepared = await prepareManagedRuntimeRequest(
        userDataPath,
        environmentId,
        {
          ...(openingBackground ? PHONE_BACKGROUND_PREPARATION : PHONE_CALL_PREPARATION),
          ...(audience === 'computer' ? { audience } : {})
        },
        openingMethod,
        signal
      )
      const { environment } = prepared
      // A record refreshed during preparation must still be the requested server.
      if (prepared.before.id !== environmentId || environment.id !== environmentId) {
        return null
      }
      const wokenByOpening = prepared.wokenPairingRevision === pairingRevision(environment)
      if (openingMethod !== undefined) {
        // Names what opened a client's link to the host and whether that woke it, so a host that
        // restarts after an idle stop can be traced to its caller. Never the call's params.
        console.debug('[mobile-relay] link to host opened', {
          host: environmentId,
          method: loggedMethod(openingMethod),
          background: openingBackground === true,
          wokeHost: wokenByOpening || (idleBefore && !isWslHostIdleStopped(environmentId))
        })
      }
      return {
        environmentId,
        fence: relayHostFence(environment),
        pairingRevision: pairingRevision(environment),
        ...(wokenByOpening ? { wokenByOpening: true as const } : {}),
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
          preparation: {
            ...PHONE_CALL_PREPARATION,
            ...(callOptions?.audience === 'computer' ? { audience: callOptions.audience } : {})
          },
          ...(callOptions?.background ? { background: true } : {}),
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
    onVmStateChanged: recipeVmAsleep.onRecipeVmHostStateChanged,
    // Its own watch: serve has no window, so the renderer catalog broadcast never runs there.
    onCatalogChanged: (listener, watchOptions) =>
      watchRuntimeEnvironmentRegistry(userDataPath, listener, 'Phone server list', {
        deferInitialBind: true,
        ...(watchOptions?.onSeeded ? { onSeeded: watchOptions.onSeeded } : {})
      }),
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
  // Every lookup these make, nested and queued ones included (tunnels, status owners, retries),
  // matches ids only: a relayed request never reaches a server named like a removed one's id.
  return {
    ...hosts,
    resolve: (...args) => withExactEnvironmentLookups(() => hosts.resolve(...args)),
    call: (...args) => withExactEnvironmentLookups(() => hosts.call(...args)),
    serverStateForOpening: async (environmentId) =>
      await withExactEnvironmentLookups(
        async () => await hosts.serverStateForOpening!(environmentId)
      ),
    watchChanges: (...args) =>
      withExactEnvironmentLookups(async () => await hosts.watchChanges(...args))
  }
}

// The method arrives unvalidated from a client's frame; a debug line keeps only a name's worth.
const LOGGED_METHOD_MAX_LENGTH = 80

function loggedMethod(method: string): string {
  return method.length > LOGGED_METHOD_MAX_LENGTH
    ? `${method.slice(0, LOGGED_METHOD_MAX_LENGTH)}…`
    : method
}

export function pairingRevision(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

function relayHostFence(environment: KnownRuntimeEnvironment): string {
  return `${pairingRevision(environment)}\0${environment.runtimeId}`
}
