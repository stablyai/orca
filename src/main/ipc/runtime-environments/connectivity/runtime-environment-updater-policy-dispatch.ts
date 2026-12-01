import type { RemoteServerUpdaterSnapshot } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isReleaseChannel } from '../../../../shared/updater/release-channel'
import { normalizeUpdateDelayDays } from '../../../../shared/updater/update-delay'
import { getActiveTeamCapabilities } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { Store } from '../../../persistence/loading-store/store'
import { ensureAutoUpdaterConfigured } from '../../../updater/lifecycle/main-window-updater'
import type { RemoteServerUpdatePolicyContext } from '../../../updater/releases/remote-server-release-policy'
import { getEmergencyUpdateFloor } from '../../../updater/releases/updater-emergency-policy'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { getRuntimeEnvironmentTransportGeneration } from '../connections/runtime-environment-transport-generation'
import { runtimeEnvironmentCallFailure } from '../requests/runtime-environment-call-failure'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import { isRuntimeEnvironmentManuallyDisconnected } from './runtime-environment-manual-disconnect'
import {
  enforceRemoteServerUpdaterPolicy,
  type RemoteServerUpdaterPolicyGateResult
} from './runtime-environment-updater-policy-gate'

export async function readDesktopRemoteServerUpdatePolicyContext(
  store: Store
): Promise<RemoteServerUpdatePolicyContext> {
  await ensureAutoUpdaterConfigured()
  const override = store.getUI().releaseChannelOverride
  return {
    teamPolicy: getActiveTeamCapabilities()?.teamPolicy,
    emergencyFloor: getEmergencyUpdateFloor(),
    memberChannel: isReleaseChannel(override) ? override : null,
    getUpdateDelayDays: () => normalizeUpdateDelayDays(store.getSettings().updateDelayDays)
  }
}

export async function applyRemoteServerUpdaterPolicyGate({
  userDataPath,
  environment,
  args,
  params,
  getPolicyContext
}: {
  userDataPath: string
  environment: Pick<KnownRuntimeEnvironment, 'id' | 'runtimeId'>
  args: {
    method: string
    timeoutMs?: number
    expectedEnvironmentPairingRevision?: number
    expectedEnvironmentRuntimeId?: string
    background?: boolean
    wake?: boolean
  }
  params: unknown
  getPolicyContext: () => Promise<RemoteServerUpdatePolicyContext>
}): Promise<RemoteServerUpdaterPolicyGateResult> {
  const transportGeneration = getRuntimeEnvironmentTransportGeneration(environment.id)
  const callHost = async <TResult>(method: 'status.get' | 'updater.getStatus') => {
    try {
      return (await callRuntimeEnvironment(
        userDataPath,
        environment.id,
        method,
        undefined,
        args.timeoutMs,
        args.expectedEnvironmentPairingRevision,
        undefined,
        {
          expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
          background: args.background === true,
          wake: args.wake === true
        }
      )) as RuntimeRpcResponse<TResult>
    } catch (error) {
      const failure = runtimeEnvironmentCallFailure(environment, method, error)
      if (failure) {
        return failure
      }
      throw error
    }
  }
  return enforceRemoteServerUpdaterPolicy({
    environment,
    method: args.method,
    params,
    getPolicyContext,
    getCachedStatus: (environmentId) =>
      getRuntimeEnvironmentStatusSnapshot(environmentId)?.status ?? null,
    readRuntimeStatus: () => callHost<RuntimeStatus>('status.get'),
    readUpdaterSnapshot: () => callHost<RemoteServerUpdaterSnapshot>('updater.getStatus'),
    isRetired: () =>
      getRuntimeEnvironmentTransportGeneration(environment.id) !== transportGeneration ||
      isRuntimeEnvironmentManuallyDisconnected(environment.id)
  })
}
