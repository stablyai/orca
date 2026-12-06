import {
  pairedRuntimeBrowserClientHostId,
  pairedRuntimeBrowserClientHostsPage
} from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { prepareRuntimeEnvironmentBrowserPlacement } from '../browser-hosting/runtime-environment-browser-placement'
import { classifyRuntimeEnvironmentHost } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { wslHostsGateOpen } from '../../../wsl/host-lifecycle/wsl-host-gate'
import {
  getWslHostPhoneGate,
  getWslHostService,
  onWslHostStatusesChanged
} from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import { getRuntimeEnvironmentRegistryRoot } from '../catalog/runtime-environment-registry-root'
import { getActiveTeamCapabilities } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'
import {
  createPairedServerRelayHosts,
  type RelayableEnvironment
} from './paired-server-relay-hosts'

let rewriteStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null
let rewriteUpdaterStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null

const retirementListeners = new Set<(environmentId: string) => void>()

export function retireMobileDesktopRelayEnvironment(environmentId: string): void {
  for (const listener of retirementListeners) {
    listener(environmentId)
  }
}

/** Servers a phone may reach, each with its WSL host reach (null for any other server). */
async function listRelayableEnvironments(userDataPath: string): Promise<RelayableEnvironment[]> {
  // One records read per list: the phone polls it every few seconds.
  const wslReaches = wslHostsGateOpen() ? await getWslHostPhoneGate()?.reachAll() : undefined
  const relayable: RelayableEnvironment[] = []
  for (const environment of await listEnvironments(userDataPath)) {
    const reach =
      classifyRuntimeEnvironmentHost(environment).kind === 'wsl'
        ? (wslReaches?.get(environment.id) ?? 'hidden')
        : null
    if (reach !== 'hidden') {
      relayable.push({ environment, reach })
    }
  }
  return relayable
}

/** Relay requests use exact saved environment IDs. */
export function createRuntimeEnvironmentMobileRelayHosts(
  getSettingsReader?: () => RemoteServerPolicySettingsReader | null | undefined
): MobileDesktopRelayHosts {
  const userDataPath = getRuntimeEnvironmentRegistryRoot()
  return {
    ...createPairedServerRelayHosts({
      userDataPath,
      listRelayable: () => listRelayableEnvironments(userDataPath),
      // A WSL host's reach (hidden, stopped, ready) is part of its listing too.
      onReachChanged: (listener) =>
        onWslHostStatusesChanged(() => {
          for (const status of getWslHostService()?.getStatuses() ?? []) {
            if (status.state !== 'ready') {
              listener({ environmentId: status.environmentId, inContact: false })
            }
          }
          listener()
        })
    }),
    // A WSL listing carries its reach; any other server's is null, and a hidden host is not listed.
    isOwnWslHost: async (environmentId) =>
      (await listRelayableEnvironments(userDataPath)).some(
        ({ environment, reach }) => environment.id === environmentId && reach !== null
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
    }
  }
}
