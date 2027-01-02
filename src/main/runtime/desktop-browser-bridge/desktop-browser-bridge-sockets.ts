import {
  DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES,
  DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY
} from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type {
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { getManagedOrcadFenceEnvironmentId } from '#shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { isRemoteCliControlAllowed } from '#shared/remote-runtime/ssh/ssh-remote-cli-control'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { isTeamBrowserUseBlocked } from '../../browser/browser-team-policy'
import type { DesktopBrowserBridgeCandidate } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { pairedDesktopInstanceId } from '../environments/connections/paired-desktop-instance-id'
import { isRuntimeEnvironmentManuallyDisconnected } from '../environments/connectivity/runtime-environment-manual-disconnect'
import { subscribePreparedRemoteRuntimeTransport } from '../environments/shared-host-folder-scope'
import { getRuntimeEnvironmentStatus } from '../environments/status/runtime-environment-status-probe'
import { isDesktopBrowserBridgeHostStopped } from './desktop-browser-bridge-reconcile'
import { isSshTargetBrowsingRouted } from './desktop-browser-bridge-unrouted-sync'

const ATTACH_TIMEOUT_MS = 15_000
type Connections = Pick<SshConnectionManager, 'getState'> | null

type AttachDesktopBrowserBridgeGuard = {
  signal: AbortSignal
  prepareSignal: AbortSignal
  check(targetId: string | undefined): void
}

export function isDesktopBrowserBridgeCandidate(
  environmentId: string,
  target: SshTarget | undefined,
  connections: Connections
): boolean {
  return (
    !!target &&
    !isTeamBrowserUseBlocked() &&
    isRemoteCliControlAllowed(target) &&
    !isDesktopBrowserBridgeHostStopped(target.id) &&
    connections?.getState(target.id)?.status === 'connected' &&
    getManagedOrcadFenceEnvironmentId(target) === environmentId &&
    !isRuntimeEnvironmentManuallyDisconnected(environmentId) &&
    isSshTargetBrowsingRouted(target.id)
  )
}

export async function listDesktopBrowserBridgeCandidates(
  userDataPath: string,
  connections: Connections
): Promise<DesktopBrowserBridgeCandidate[]> {
  if (isTeamBrowserUseBlocked()) {
    return []
  }
  const candidates: DesktopBrowserBridgeCandidate[] = []
  // Why: a managed host's eligibility follows its orcad claim, not whether it is listed in SSH
  // settings; environment recipes connect runtime-owned targets that are claimed the same way.
  for (const target of getSshTargetRegistryStore()?.getOrcadRuntimeClaims().listTargets() ?? []) {
    const environmentId = getManagedOrcadFenceEnvironmentId(target)
    if (!environmentId || !isDesktopBrowserBridgeCandidate(environmentId, target, connections)) {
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
    candidates.push({ environmentId, targetId: target.id, hostLabel: target.label })
  }
  return candidates
}

export async function supportsDesktopBrowserBridge(
  userDataPath: string,
  environmentId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, undefined, {
    observeOnly: true,
    ...(signal ? { signal } : {})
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
  guard?: AttachDesktopBrowserBridgeGuard
): Promise<RemoteRuntimeTransportSubscription> {
  const { ensureOrcadManagedTunnel } =
    await import('../../managed-server/lifecycle/orcad-managed-tunnel')
  if (guard) {
    guard.prepareSignal.throwIfAborted()
    await waitForPromiseWithSignal(
      ensureOrcadManagedTunnel(userDataPath, environmentId),
      guard.prepareSignal
    )
    guard.prepareSignal.throwIfAborted()
  } else {
    await ensureOrcadManagedTunnel(userDataPath, environmentId)
  }
  const resolved = Promise.all([
    resolveEnvironment(userDataPath, environmentId),
    pairedDesktopInstanceId(userDataPath)
  ])
  const [environment, bridgeClientId] = guard
    ? await waitForPromiseWithSignal(resolved, guard.prepareSignal)
    : await resolved
  if (guard) {
    guard.prepareSignal.throwIfAborted()
    guard.check(
      environment.id === environmentId ? getOrcadSshDeployment(environment)?.sshTargetId : undefined
    )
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
      onError: (error) => callbacks.onError(error),
      onClose: callbacks.onClose
    },
    {
      ...(guard ? { signal: guard.signal } : {}),
      clientCapabilities: [
        ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
        ...DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES
      ]
    }
  )
}
