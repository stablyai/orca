import {
  pairedRuntimeBrowserClientHostId,
  pairedRuntimeBrowserClientHostsPage
} from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { prepareRuntimeEnvironmentBrowserPlacement } from '../browser-hosting/runtime-environment-browser-placement'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { isWslHostIdleStopped } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'
import {
  getWslHostService,
  onWslHostStatusesChanged
} from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import { getRuntimeEnvironmentRegistryRoot } from '../catalog/runtime-environment-registry-root'
import { getActiveTeamCapabilities } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'
import { createPairedServerRelayHosts } from './paired-server-relay-hosts'
import {
  findRelayableEnvironment,
  listRelayableEnvironments
} from './relayable-runtime-environments'

let rewriteStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null
let rewriteUpdaterStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null

const retirementListeners = new Set<(environmentId: string) => void>()

export function retireMobileDesktopRelayEnvironment(environmentId: string): void {
  for (const listener of retirementListeners) {
    listener(environmentId)
  }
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
      findRelayable: (environmentId) => findRelayableEnvironment(userDataPath, environmentId),
      isIdleStopped: isWslHostIdleStopped,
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
      (await findRelayableEnvironment(userDataPath, environmentId))?.reach != null,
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
