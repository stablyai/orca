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
  try {
    await ensureAutoUpdaterConfigured()
  } catch (error) {
    console.warn(
      '[remote-server-update-policy] auto-updater setup failed; continuing with current policy state:',
      error
    )
  }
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
  getPolicyContext,
  signal,
  isRetired: callerIsRetired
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
  signal?: AbortSignal
  isRetired?: () => boolean
}): Promise<RemoteServerUpdaterPolicyGateResult> {
  const transportGeneration = getRuntimeEnvironmentTransportGeneration(environment.id)
  const checkRetired = (): boolean =>
    Boolean(callerIsRetired?.()) ||
    signal?.aborted === true ||
    getRuntimeEnvironmentTransportGeneration(environment.id) !== transportGeneration ||
    isRuntimeEnvironmentManuallyDisconnected(environment.id)
  const callHost = async <TResult>(method: 'status.get' | 'updater.getStatus') => {
    if (checkRetired()) {
      return {
        id: method,
        ok: false as const,
        error: { code: 'remote_runtime_unavailable', message: 'The server connection was reset.' }
      }
    }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callRuntimeEnvironment returns RuntimeRpcResponse<unknown> whose payload matches the requested RPC method.
      return (await callRuntimeEnvironment(
        userDataPath,
        environment.id,
        method,
        undefined,
        args.timeoutMs,
        args.expectedEnvironmentPairingRevision,
        undefined,
        {
          signal,
          expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
          background: args.background === true,
          wake: args.wake === true
        }
      )) as RuntimeRpcResponse<TResult>
    } catch (error) {
      if (checkRetired()) {
        return {
          id: method,
          ok: false as const,
          error: { code: 'remote_runtime_unavailable', message: 'The server connection was reset.' }
        }
      }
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
    getCachedStatus: (environmentId) => {
      const cached = getRuntimeEnvironmentStatusSnapshot(environmentId)?.status ?? null
      if (
        cached &&
        args.expectedEnvironmentRuntimeId &&
        cached.runtimeId !== args.expectedEnvironmentRuntimeId
      ) {
        return null
      }
      return cached
    },
    readRuntimeStatus: () => callHost<RuntimeStatus>('status.get'),
    readUpdaterSnapshot: () => callHost<RemoteServerUpdaterSnapshot>('updater.getStatus'),
    isRetired: checkRetired
  })
}
