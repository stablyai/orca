import { describePairedServerHosts } from '../../../../shared/remote-runtime/host-catalog/paired-server-hosts'
import {
  pairedRuntimeBrowserClientHostId,
  pairedRuntimeBrowserClientHostsPage
} from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { prepareRuntimeEnvironmentBrowserPlacement } from '../browser-hosting/runtime-environment-browser-placement'
import {
  getPreferredPairingOffer,
  isWslHostRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  prepareManagedRuntimeRequest,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import type { WslHostPhoneReach } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import { isWslHostIdleStopped } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import {
  getWslHostService,
  onWslHostStatusesChanged
} from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import {
  findRelayableEnvironment,
  listRelayableEnvironments,
  type RelayableEnvironmentEntry
} from './relayable-runtime-environments'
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
import { watchRuntimeEnvironmentNotices } from './watch-runtime-environment-notices'
import { getRuntimeEnvironmentRegistryRoot } from '../catalog/runtime-environment-registry-root'
import { recipeVmServerState } from '../managed-orcad/runtime-environment-recipe-vm-wake'
import { RECIPE_VM_PHONE_OPEN_HOLD_MS } from '../../../../shared/remote-runtime/recipe-vm-wake'
import { getActiveTeamCapabilities } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'

let rewriteStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null
let rewriteUpdaterStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null

const retirementListeners = new Set<(environmentId: string) => void>()

export function retireMobileDesktopRelayEnvironment(environmentId: string): void {
  for (const listener of retirementListeners) {
    listener(environmentId)
  }
}

// Why: a WSL host is this desktop's own distro; a phone reaches it only while it already runs.
// A phone's open of a sleeping recipe VM is answered before the phone itself gives up.
const PHONE_CALL_PREPARATION: ManagedRuntimeCallPreparation = {
  wslStart: 'never',
  recipeVmHoldMs: RECIPE_VM_PHONE_OPEN_HOLD_MS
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

/** Relay requests use exact saved environment IDs. */
export function createRuntimeEnvironmentMobileRelayHosts(
  getSettingsReader?: () => RemoteServerPolicySettingsReader | null | undefined
): MobileDesktopRelayHosts {
  const userDataPath = getRuntimeEnvironmentRegistryRoot()
  return {
    list: async () => {
      const relayable = await listRelayableEnvironments(userDataPath)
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
        statusByEnvironmentId
      }
    },
    // A WSL listing carries its reach; any other server's is null, and a hidden host is not listed.
    isOwnWslHost: async (environmentId) =>
      (await findRelayableEnvironment(userDataPath, environmentId))?.reach != null,
    configuredIds: async () =>
      (await listEnvironments(userDataPath)).map((environment) => environment.id),
    resolve: async (environmentId, openingMethod, signal, openingBackground, audience) => {
      if (!(await findRelayableEnvironment(userDataPath, environmentId))) {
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
    call: (host, method, params, options) =>
      callRuntimeEnvironment(
        userDataPath,
        host.environmentId,
        method,
        params,
        options?.timeoutMs,
        options?.expected?.pairingRevision,
        undefined,
        {
          preparation: {
            ...PHONE_CALL_PREPARATION,
            ...(options?.audience === 'computer' ? { audience: options.audience } : {})
          },
          ...(options?.background ? { background: true } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
          ...(options?.expected?.runtimeId
            ? { expectedEnvironmentRuntimeId: options.expected.runtimeId }
            : {})
        }
      ),
    enforceUpdaterPolicy: async ({ host, method, params, signal }) => {
      const { dispatchRemoteServerUpdaterPolicy } =
        await import('../connectivity/remote-server-updater-policy-gate')
      return dispatchRemoteServerUpdaterPolicy({
        userDataPath,
        environmentId: host.environmentId,
        runtimeId: null,
        expectedPairingRevision: host.pairingRevision,
        method,
        params,
        settingsReader: getSettingsReader?.(),
        signal
      })
    },
    prepareRelayedStatus: async () => {
      if (getActiveTeamCapabilities()?.teamPolicy !== undefined && !rewriteStatusResultFn) {
        const mod = await import('../../../updater/releases/remote-server-release-policy')
        rewriteStatusResultFn = mod.rewriteStatusResultWithClientPolicy
        rewriteUpdaterStatusResultFn = mod.rewriteUpdaterStatusResultWithClientPolicy
      }
    },
    rewriteRelayedStatus: (result) =>
      getActiveTeamCapabilities()?.teamPolicy !== undefined && rewriteStatusResultFn !== null
        ? rewriteStatusResultFn(result)
        : false,
    rewriteRelayedUpdaterStatus: (result) =>
      getActiveTeamCapabilities()?.teamPolicy !== undefined && rewriteUpdaterStatusResultFn !== null
        ? rewriteUpdaterStatusResultFn(result)
        : false,
    serverStateForOpening: async (environmentId) =>
      await recipeVmServerState(userDataPath, environmentId),
    userDisconnects: runtimeEnvironmentManualDisconnectCount,
    hostsBrowserPage: pairedRuntimeBrowserClientHostsPage,
    browserHostClientId: pairedRuntimeBrowserClientHostId,
    prepareBrowserHost: (host, enabled) =>
      prepareRuntimeEnvironmentBrowserPlacement(userDataPath, {
        selector: host.environmentId,
        expectedPairingRevision: host.pairingRevision,
        preference: 'auto',
        requireStatus: true,
        enabled
      }),
    onEnvironmentRetired: (listener) => {
      retirementListeners.add(listener)
      return () => retirementListeners.delete(listener)
    },
    // A WSL host's reach (hidden, stopped, ready) is part of its listing too.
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
      const stopWsl = onWslHostStatusesChanged(() => {
        for (const status of getWslHostService()?.getStatuses() ?? []) {
          if (status.state !== 'ready') {
            listener({ environmentId: status.environmentId, inContact: false })
          }
        }
        listener()
      })
      return () => {
        stopStatus()
        stopWsl()
      }
    },
    // Its own watch: serve has no window, so the renderer catalog broadcast never runs there.
    onCatalogChanged: (listener) =>
      watchRuntimeEnvironmentRegistry(userDataPath, listener, 'Phone server list', {
        deferInitialBind: true
      }),
    watchChanges: async (host, expected, callbacks) =>
      await watchRuntimeEnvironmentChanges({
        userDataPath,
        environmentId: host.environmentId,
        expected,
        preparation: PHONE_CALL_PREPARATION,
        findEnvironment: () => relayableIdentity(userDataPath, host.environmentId),
        callbacks
      }),
    // A background stream: it never starts a WSL host or wakes a recipe VM.
    watchNotices: (host, expected, callbacks) =>
      watchRuntimeEnvironmentNotices({
        userDataPath,
        environmentId: host.environmentId,
        expected,
        findEnvironment: () => relayableIdentity(userDataPath, host.environmentId),
        callbacks
      })
  }
}

// The method arrives unvalidated from a client's frame; a debug line keeps only a name's worth.
const LOGGED_METHOD_MAX_LENGTH = 80

function loggedMethod(method: string): string {
  return method.length > LOGGED_METHOD_MAX_LENGTH
    ? `${method.slice(0, LOGGED_METHOD_MAX_LENGTH)}…`
    : method
}

async function relayableIdentity(userDataPath: string, environmentId: string) {
  const env = (await findRelayableEnvironment(userDataPath, environmentId))?.environment
  return env ? { pairingRevision: pairingRevision(env), runtimeId: env.runtimeId } : undefined
}

function pairingRevision(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

function relayHostFence(environment: KnownRuntimeEnvironment): string {
  return `${pairingRevision(environment)}\0${environment.runtimeId}`
}
