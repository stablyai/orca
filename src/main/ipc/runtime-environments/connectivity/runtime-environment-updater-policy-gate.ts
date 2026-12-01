import type {
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { UpdaterCheckParams } from '../../../../shared/rpc-contract/updater/updater-params'
import type { UpdateCheckOptions } from '../../../../shared/updater/update-status-types'
import { getCompiledSchema } from '../../../schema-validation/zod-schema-compilation'
import {
  canInstallRemoteServerUpdate,
  desktopRemoteServerUpdateApprovals,
  resolveRemoteServerReleaseTarget,
  type RemoteServerReleasePolicyDeps,
  type RemoteServerUpdateApprovalStore,
  type RemoteServerUpdatePolicyContext
} from '../../../updater/releases/remote-server-release-policy'

import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { runtimeEnvironmentCallFailure } from '../requests/runtime-environment-call-failure'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'

export const REMOTE_UPDATE_POLICY_BLOCKED_CODE = 'remote_update_policy_blocked' as const

export type RemoteServerUpdaterPolicyGateResult =
  | { kind: 'forward'; params: unknown }
  | { kind: 'respond'; response: RuntimeRpcResponse<unknown> }

type GateEnvironment = {
  id: string
  runtimeId?: string | null
}

const DEFAULT_AUTOMATIC_SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
}

function policyBlockedResponse(
  method: string,
  runtimeId: string | null | undefined
): RuntimeRpcResponse<never> {
  return {
    id: method,
    ok: false,
    error: {
      code: REMOTE_UPDATE_POLICY_BLOCKED_CODE,
      message: REMOTE_UPDATE_POLICY_BLOCKED_CODE
    },
    ...(runtimeId ? { _meta: { runtimeId } } : {})
  }
}

function extractRequestedCheckOptions(params: unknown): UpdateCheckOptions | null {
  if (params === undefined) {
    return {}
  }
  const parsed = getCompiledSchema(UpdaterCheckParams).safeParse(params)
  if (!parsed.success) {
    return null
  }
  const { includePrerelease, includePerfPrerelease, ignoreUpdateDelay } = parsed.data
  return {
    ...(includePrerelease !== undefined ? { includePrerelease } : {}),
    ...(includePerfPrerelease !== undefined ? { includePerfPrerelease } : {}),
    ...(ignoreUpdateDelay !== undefined ? { ignoreUpdateDelay } : {})
  }
}

export async function enforceRemoteServerUpdaterPolicy({
  environment,
  method,
  params,
  getPolicyContext,
  getCachedStatus,
  readUpdaterSnapshot,
  approvals = desktopRemoteServerUpdateApprovals,
  deps
}: {
  environment: GateEnvironment
  method: string
  params: unknown
  getPolicyContext: () => RemoteServerUpdatePolicyContext | Promise<RemoteServerUpdatePolicyContext>
  getCachedStatus: (environmentId: string) => RuntimeStatus | null
  readUpdaterSnapshot: () => Promise<RuntimeRpcResponse<RemoteServerUpdaterSnapshot>>
  approvals?: RemoteServerUpdateApprovalStore
  deps?: RemoteServerReleasePolicyDeps
}): Promise<RemoteServerUpdaterPolicyGateResult> {
  if (method !== 'updater.check' && method !== 'updater.install') {
    return { kind: 'forward', params }
  }

  if (method === 'updater.install') {
    const snapshotResponse = await readUpdaterSnapshot()
    if (!snapshotResponse.ok) {
      return { kind: 'respond', response: snapshotResponse }
    }
    const snapshot = snapshotResponse.result
    if (snapshot.status.state !== 'downloaded') {
      return { kind: 'forward', params }
    }
    const policyContext = await getPolicyContext()
    const check = canInstallRemoteServerUpdate(
      snapshot.appVersion,
      snapshot.status.version,
      policyContext,
      approvals.get(environment.id)
    )
    if (!check.allowed) {
      return {
        kind: 'respond',
        response: policyBlockedResponse(method, snapshot.runtimeId || environment.runtimeId)
      }
    }
    return { kind: 'forward', params }
  }

  const checkOptions = extractRequestedCheckOptions(params)
  if (!checkOptions) {
    return { kind: 'forward', params }
  }

  const cachedStatus = getCachedStatus(environment.id)
  let serverCurrentVersion = cachedStatus?.appVersion?.trim() ?? ''
  let serverRuntimeId = cachedStatus?.runtimeId ?? environment.runtimeId ?? ''
  let serverSupport = cachedStatus?.remoteUpdateSupport
  const hostPlatform = cachedStatus?.hostPlatform

  if (!serverCurrentVersion) {
    const snapshotResponse = await readUpdaterSnapshot()
    if (!snapshotResponse.ok) {
      return { kind: 'respond', response: snapshotResponse }
    }
    serverCurrentVersion = snapshotResponse.result.appVersion.trim()
    serverRuntimeId = snapshotResponse.result.runtimeId
    serverSupport = snapshotResponse.result.support
  }

  if (serverSupport && !serverSupport.automatic) {
    return { kind: 'forward', params: checkOptions }
  }

  const resolvedSupport = serverSupport ?? DEFAULT_AUTOMATIC_SUPPORT
  const policyContext = await getPolicyContext()
  const resolution = await resolveRemoteServerReleaseTarget(
    {
      currentVersion: serverCurrentVersion,
      hostPlatform,
      installMode: resolvedSupport.installMode
    },
    checkOptions,
    policyContext,
    deps
  )

  if (resolution.kind === 'refused') {
    approvals.delete(environment.id)
    return { kind: 'respond', response: policyBlockedResponse(method, serverRuntimeId) }
  }

  if (resolution.kind === 'not-available') {
    approvals.delete(environment.id)
    const snapshot: RemoteServerUpdaterSnapshot = {
      appVersion: serverCurrentVersion,
      runtimeId: serverRuntimeId,
      support: resolvedSupport,
      status: {
        state: 'not-available',
        userInitiated: true,
        ...(resolution.delayedUpdate ? { delayedUpdate: resolution.delayedUpdate } : {})
      }
    }
    return {
      kind: 'respond',
      response: {
        id: method,
        ok: true,
        result: snapshot,
        _meta: { runtimeId: serverRuntimeId }
      }
    }
  }

  if (resolution.kind === 'unavailable') {
    approvals.delete(environment.id)
    if (resolution.policyEnforced) {
      return { kind: 'respond', response: policyBlockedResponse(method, serverRuntimeId) }
    }
    return { kind: 'forward', params: checkOptions }
  }

  approvals.set(environment.id, {
    serverCurrentVersion,
    policy: resolution.policy,
    tags: resolution.approvedTags
  })

  const forwardedParams: Record<string, unknown> = {
    includePrerelease: resolution.policy.includePrerelease,
    includePerfPrerelease: resolution.policy.isPerfCheck,
    ...(resolution.policy.delayDays > 0
      ? { ignoreUpdateDelay: false }
      : checkOptions.ignoreUpdateDelay !== undefined
        ? { ignoreUpdateDelay: checkOptions.ignoreUpdateDelay }
        : {}),
    targetTag: resolution.targetTag
  }
  return { kind: 'forward', params: forwardedParams }
}

export async function applyRemoteServerUpdaterPolicyGate({
  userDataPath,
  environment,
  args,
  params,
  getPolicyContext
}: {
  userDataPath: string
  environment: KnownRuntimeEnvironment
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
  return enforceRemoteServerUpdaterPolicy({
    environment,
    method: args.method,
    params,
    getPolicyContext,
    getCachedStatus: (environmentId) =>
      getRuntimeEnvironmentStatusSnapshot(environmentId)?.status ?? null,
    readUpdaterSnapshot: async () => {
      try {
        return (await callRuntimeEnvironment(
          userDataPath,
          environment.id,
          'updater.getStatus',
          undefined,
          args.timeoutMs,
          args.expectedEnvironmentPairingRevision,
          undefined,
          {
            expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
            background: args.background === true,
            wake: args.wake === true
          }
        )) as RuntimeRpcResponse<RemoteServerUpdaterSnapshot>
      } catch (error) {
        const failure = runtimeEnvironmentCallFailure(environment, 'updater.getStatus', error)
        if (failure) {
          return failure
        }
        throw error
      }
    }
  })
}
