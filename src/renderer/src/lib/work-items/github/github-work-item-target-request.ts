import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { isWebClientLocation } from '../../../app-shell/platform/web-client-location'
import { GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { GITHUB_EXACT_OPERATION_UNSUPPORTED } from '../../../../../shared/github/work-items/work-item-target'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '@/web/runtime/client/web-runtime-request-registry'
import {
  GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY,
  GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY,
  GITHUB_EXACT_DETAILS_READ_INTENT_RUNTIME_CAPABILITY
} from '../../../../../shared/work-items/task-source-runtime-capabilities'

// Capture before the probe and carry the same authority through the actual queued dispatch.
export async function callGitHubTargetOperation<Method extends TypedReplyMethod>(args: {
  target: RuntimeClientTarget
  ownerRepo?: GitHubOwnerRepo | null
  expectedGhAccount?: GhAccountBinding | null
  method: Method
  params: Record<string, unknown>
  local: (exact: {
    ownerRepo?: GitHubOwnerRepo
    canonical?: boolean
    expectedGhAccount?: GhAccountBinding | null
  }) => Promise<RpcResultByMethod[Method]>
  read?: boolean
  canonical?: boolean
  rpcOptions?: Parameters<typeof callRuntimeRpc>[3]
  timeoutMs?: number
}): Promise<RpcResultByMethod[Method]> {
  let target = args.target
  if (target.kind === 'local' && isWebClientLocation()) {
    const { requireActiveEnvironment } = await import('@/web/runtime/client/web-runtime-session')
    target = { kind: 'environment', environmentId: requireActiveEnvironment().id }
  }
  if (target.kind === 'local') {
    return args.local({
      ...(args.ownerRepo ? { ownerRepo: args.ownerRepo } : {}),
      ...(args.canonical !== undefined ? { canonical: args.canonical } : {}),
      ...(args.expectedGhAccount !== undefined ? { expectedGhAccount: args.expectedGhAccount } : {})
    })
  }
  const environmentId = target.environmentId
  const revision = captureRuntimeEnvironmentRequestRevision(
    environmentId,
    args.rpcOptions?.expectedEnvironmentPairingRevision
  )
  const generation = getRuntimeEnvironmentConnectionGeneration(environmentId)
  const assertCurrent = () => {
    args.rpcOptions?.beforeSend?.()
    if (
      getRuntimeEnvironmentRevision(environmentId) !== revision ||
      getRuntimeEnvironmentConnectionGeneration(environmentId) !== generation
    ) {
      throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
    }
  }
  const status =
    args.ownerRepo || args.canonical === true
      ? await callRuntimeRpc(target, 'status.get', undefined, {
          ...args.rpcOptions,
          timeoutMs: 15_000,
          expectedEnvironmentPairingRevision: revision,
          beforeSend: assertCurrent
        })
      : null
  assertCurrent()
  const supported =
    status?.capabilities?.includes(GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY) === true
  const details = args.method === 'github.workItemDetails'
  const explicitIntent =
    details &&
    status?.capabilities?.includes(GITHUB_EXACT_DETAILS_READ_INTENT_RUNTIME_CAPABILITY) === true
  const legacyCanonical =
    details && status?.capabilities?.includes(GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY) === true
  if (args.canonical === true && !explicitIntent && !(legacyCanonical && args.ownerRepo)) {
    throw new Error(GITHUB_EXACT_OPERATION_UNSUPPORTED)
  }
  if (args.ownerRepo && !supported && !args.read) {
    throw new Error(GITHUB_EXACT_OPERATION_UNSUPPORTED)
  }
  const result = await callRuntimeRpc<RpcResultByMethod[Method]>(
    target,
    args.method,
    {
      ...args.params,
      ...(args.ownerRepo &&
      (explicitIntent || (legacyCanonical ? args.canonical === true : supported))
        ? { ownerRepo: args.ownerRepo }
        : {}),
      ...(explicitIntent && args.canonical !== undefined ? { canonical: args.canonical } : {}),
      ...(args.expectedGhAccount !== undefined &&
      status?.capabilities?.includes(GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY)
        ? { expectedGhAccount: args.expectedGhAccount }
        : {})
    },
    {
      ...args.rpcOptions,
      ...(status === null && args.expectedGhAccount !== undefined
        ? {
            paramsForStatus: (observed: RuntimeStatus | null) => ({
              ...args.params,
              ...(observed?.capabilities?.includes(GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY)
                ? { expectedGhAccount: args.expectedGhAccount }
                : {})
            })
          }
        : {}),
      timeoutMs: args.timeoutMs ?? 30_000,
      expectedEnvironmentPairingRevision: revision,
      expectedEnvironmentRuntimeId:
        args.rpcOptions?.expectedEnvironmentRuntimeId ?? status?.runtimeId,
      beforeSend: assertCurrent
    }
  )
  if (args.read) {
    assertCurrent()
  }
  return result
}
