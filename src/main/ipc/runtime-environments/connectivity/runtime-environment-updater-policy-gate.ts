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
  revalidateDownloadedRemoteServerUpdate,
  type RemoteServerReleasePolicyDeps,
  type RemoteServerUpdateApprovalStore,
  type RemoteServerUpdatePolicyContext
} from '../../../updater/releases/remote-server-release-policy'

export const REMOTE_UPDATE_POLICY_BLOCKED_CODE = 'remote_update_policy_blocked' as const
const REMOTE_UPDATE_RETIRED_CODE = 'remote_runtime_unavailable' as const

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
    error: { code: REMOTE_UPDATE_POLICY_BLOCKED_CODE, message: REMOTE_UPDATE_POLICY_BLOCKED_CODE },
    ...(runtimeId ? { _meta: { runtimeId } } : {})
  }
}

function retiredResponse(
  method: string,
  runtimeId: string | null | undefined
): RemoteServerUpdaterPolicyGateResult {
  return {
    kind: 'respond',
    response: {
      id: method,
      ok: false,
      error: { code: REMOTE_UPDATE_RETIRED_CODE, message: 'The server connection was reset.' },
      ...(runtimeId ? { _meta: { runtimeId } } : {})
    }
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

async function resolveCachedOrLiveStatus(
  environmentId: string,
  getCachedStatus: (environmentId: string) => RuntimeStatus | null,
  readRuntimeStatus?: () => Promise<RuntimeRpcResponse<RuntimeStatus>>
): Promise<RuntimeStatus | null> {
  const cached = getCachedStatus(environmentId)
  if (cached || !readRuntimeStatus) {
    return cached
  }
  const response = await readRuntimeStatus()
  return response.ok ? response.result : null
}

export async function enforceRemoteServerUpdaterPolicy({
  environment,
  method,
  params,
  getPolicyContext,
  getCachedStatus,
  readRuntimeStatus,
  readUpdaterSnapshot,
  isRetired,
  approvals = desktopRemoteServerUpdateApprovals,
  deps
}: {
  environment: GateEnvironment
  method: string
  params: unknown
  getPolicyContext: () => RemoteServerUpdatePolicyContext | Promise<RemoteServerUpdatePolicyContext>
  getCachedStatus: (environmentId: string) => RuntimeStatus | null
  readRuntimeStatus?: () => Promise<RuntimeRpcResponse<RuntimeStatus>>
  readUpdaterSnapshot: () => Promise<RuntimeRpcResponse<RemoteServerUpdaterSnapshot>>
  isRetired?: () => boolean
  approvals?: RemoteServerUpdateApprovalStore
  deps?: RemoteServerReleasePolicyDeps
}): Promise<RemoteServerUpdaterPolicyGateResult> {
  if (method !== 'updater.check' && method !== 'updater.install') {
    return { kind: 'forward', params }
  }
  if (isRetired?.()) {
    return retiredResponse(method, environment.runtimeId)
  }
  const policyDeps: RemoteServerReleasePolicyDeps | undefined = isRetired
    ? { ...deps, isRetired: () => Boolean(isRetired() || deps?.isRetired?.()) }
    : deps

  if (method === 'updater.install') {
    const snapshotResponse = await readUpdaterSnapshot()
    if (isRetired?.()) {
      return retiredResponse(method, environment.runtimeId)
    }
    if (!snapshotResponse.ok) {
      return { kind: 'respond', response: snapshotResponse }
    }
    const snapshot = snapshotResponse.result
    if (snapshot.status.state !== 'downloaded') {
      return { kind: 'forward', params }
    }
    const policyContext = await getPolicyContext()
    if (isRetired?.()) {
      return retiredResponse(method, snapshot.runtimeId || environment.runtimeId)
    }
    const approval = approvals.get(environment.id)
    let check = canInstallRemoteServerUpdate(
      snapshot.appVersion,
      snapshot.status.version,
      policyContext,
      approval
    )
    // Revalidate the downloaded version itself against current policy when no check approval is in
    // memory, the server version changed, or a policy change invalidated the stored approval.
    if (
      !check.allowed &&
      (!approval ||
        approval.serverCurrentVersion !== snapshot.appVersion ||
        check.reason === 'policy-changed')
    ) {
      const cachedStatus = await resolveCachedOrLiveStatus(
        environment.id,
        getCachedStatus,
        readRuntimeStatus
      )
      if (isRetired?.()) {
        return retiredResponse(method, snapshot.runtimeId || environment.runtimeId)
      }
      check = await revalidateDownloadedRemoteServerUpdate(
        {
          currentVersion: snapshot.appVersion,
          hostPlatform: cachedStatus?.hostPlatform,
          installMode: snapshot.support.installMode
        },
        snapshot.status.version,
        policyContext,
        policyDeps
      )
      if (isRetired?.()) {
        return retiredResponse(method, snapshot.runtimeId || environment.runtimeId)
      }
    }
    return check.allowed
      ? { kind: 'forward', params }
      : {
          kind: 'respond',
          response: policyBlockedResponse(method, snapshot.runtimeId || environment.runtimeId)
        }
  }

  const checkOptions = extractRequestedCheckOptions(params)
  if (!checkOptions) {
    return {
      kind: 'respond',
      response: {
        id: method,
        ok: false,
        error: { code: 'invalid_params', message: 'Invalid updater.check parameters.' },
        ...(environment.runtimeId ? { _meta: { runtimeId: environment.runtimeId } } : {})
      }
    }
  }

  const approvalToken = approvals.begin(environment.id)
  try {
    const status = await resolveCachedOrLiveStatus(
      environment.id,
      getCachedStatus,
      readRuntimeStatus
    )
    if (isRetired?.()) {
      return retiredResponse(method, environment.runtimeId)
    }
    let serverCurrentVersion = status?.appVersion?.trim() ?? ''
    let serverRuntimeId = status?.runtimeId ?? environment.runtimeId ?? ''
    let serverSupport = status?.remoteUpdateSupport
    const hostPlatform = status?.hostPlatform

    if (!serverCurrentVersion) {
      const snapshotResponse = await readUpdaterSnapshot()
      if (isRetired?.()) {
        return retiredResponse(method, serverRuntimeId)
      }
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
    if (isRetired?.()) {
      return retiredResponse(method, serverRuntimeId)
    }
    const resolution = await resolveRemoteServerReleaseTarget(
      {
        currentVersion: serverCurrentVersion,
        hostPlatform,
        installMode: resolvedSupport.installMode
      },
      checkOptions,
      policyContext,
      policyDeps
    )
    if (isRetired?.()) {
      return retiredResponse(method, serverRuntimeId)
    }

    if (resolution.kind === 'refused') {
      approvals.clearApproval(environment.id)
      return { kind: 'respond', response: policyBlockedResponse(method, serverRuntimeId) }
    }

    if (resolution.kind === 'not-available') {
      approvals.clearApproval(environment.id)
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
        response: { id: method, ok: true, result: snapshot, _meta: { runtimeId: serverRuntimeId } }
      }
    }

    if (resolution.kind === 'unavailable') {
      approvals.clearApproval(environment.id)
      return resolution.policyEnforced
        ? { kind: 'respond', response: policyBlockedResponse(method, serverRuntimeId) }
        : { kind: 'forward', params: checkOptions }
    }

    const committed = approvals.commit(environment.id, approvalToken, {
      serverCurrentVersion,
      policy: resolution.policy,
      tags: resolution.approvedTags
    })
    if (!committed) {
      return retiredResponse(method, serverRuntimeId)
    }

    return {
      kind: 'forward',
      params: {
        includePrerelease: resolution.policy.includePrerelease,
        includePerfPrerelease: resolution.policy.isPerfCheck,
        ...(resolution.policy.delayDays > 0
          ? { ignoreUpdateDelay: false }
          : checkOptions.ignoreUpdateDelay !== undefined
            ? { ignoreUpdateDelay: checkOptions.ignoreUpdateDelay }
            : {}),
        targetTag: resolution.targetTag
      }
    }
  } finally {
    approvals.finish(environment.id, approvalToken)
  }
}
