import {
  DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES,
  DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { subscribePreparedRemoteRuntimeTransport } from '../../runtime/environments/shared-host-folder-scope'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getManagedOrcadFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { isRemoteCliControlAllowed } from '../../../shared/remote-runtime/ssh/ssh-remote-cli-control'
import { getRuntimeEnvironmentStatus } from '../../runtime/environments/status/runtime-environment-status-probe'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { isTeamBrowserUseBlocked } from '../../browser/browser-team-policy'
import { pairedDesktopInstanceId } from '../../runtime/environments/connections/paired-desktop-instance-id'
import type { RemoteRuntimeTransportSubscriptionCallbacks } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { isRuntimeOwnedSshTarget } from '../../ssh/targets/ssh-target-runtime-ownership'
import { isDesktopBrowserBridgeHostStopped } from './desktop-browser-bridge-reconcile'
import { isSshTargetBrowsingRouted } from './desktop-browser-bridge-unrouted-sync'

const ATTACH_TIMEOUT_MS = 15_000
type Connections = Pick<SshConnectionManager, 'getState'> | null

export function bridgeCandidate(environmentId: string, targetId: string, connections: Connections) {
  const target = getSshTargetRegistryStore()?.getTarget(targetId)
  if (
    !target ||
    getManagedOrcadFenceEnvironmentId(target) !== environmentId ||
    isTeamBrowserUseBlocked() ||
    !isRemoteCliControlAllowed(target) ||
    isDesktopBrowserBridgeHostStopped(targetId) ||
    connections?.getState(targetId)?.status !== 'connected' ||
    isRuntimeEnvironmentManuallyDisconnected(environmentId) ||
    !isSshTargetBrowsingRouted(targetId)
  ) {
    return
  }
  return {
    environmentId,
    targetId,
    hostLabel: target.label,
    canDisallow: !isRuntimeOwnedSshTarget(target)
  }
}

export async function listDesktopBrowserBridgeCandidates(
  userDataPath: string,
  connections: Connections
) {
  const candidates = []
  // Recipes also claim managed servers, even when hidden from SSH settings.
  for (const target of getSshTargetRegistryStore()?.getOrcadRuntimeClaims().listTargets() ?? []) {
    const environmentId = getManagedOrcadFenceEnvironmentId(target)
    if (!environmentId || !bridgeCandidate(environmentId, target.id, connections)) {
      continue
    }
    try {
      const environment = await resolveEnvironment(userDataPath, environmentId)
      if (getOrcadSshDeployment(environment)?.sshTargetId !== target.id) {
        continue
      }
    } catch {
      continue
    }
    const current = bridgeCandidate(environmentId, target.id, connections)
    if (current) {
      candidates.push(current)
    }
  }
  return candidates
}

export async function supportsBridge(userDataPath: string, environmentId: string) {
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, undefined, {
    observeOnly: true
  })
  if (!status.ok) {
    throw new Error(status.error.code)
  }
  return (status.result.capabilities ?? []).includes(DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY)
}

export async function attachDesktopBrowserBridge(
  userDataPath: string,
  environmentId: string,
  callbacks: RemoteRuntimeTransportSubscriptionCallbacks,
  guard?: { signal: AbortSignal; check(targetId: string | undefined): void }
) {
  const { ensureOrcadManagedTunnel } =
    await import('../../managed-server/lifecycle/orcad-managed-tunnel')
  guard?.signal.throwIfAborted()
  await ensureOrcadManagedTunnel(userDataPath, environmentId)
  const [environment, bridgeClientId] = await Promise.all([
    resolveEnvironment(userDataPath, environmentId),
    pairedDesktopInstanceId(userDataPath)
  ])
  if (guard) {
    guard.signal.throwIfAborted()
    guard.check(getOrcadSshDeployment(environment)?.sshTargetId)
  }
  const connection = getPreferredPairedRuntimeConnection(environment)
  return subscribePreparedRemoteRuntimeTransport(
    environmentId,
    connection,
    'desktopBrowserBridge.attach',
    { bridgeClientId },
    ATTACH_TIMEOUT_MS,
    {
      onResponse: callbacks.onResponse,
      onError: callbacks.onError,
      onClose: callbacks.onClose
    },
    {
      signal: guard?.signal,
      clientCapabilities: [
        ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
        ...DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES
      ]
    }
  )
}
