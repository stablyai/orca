import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { REQUEST_TIMEOUT_MS } from './automation-capability-probe'

function runtimeTarget(authority: AutomationAuthorityRef): RuntimeClientTarget {
  return authority.kind === 'desktop'
    ? { kind: 'local' }
    : { kind: 'environment', environmentId: authority.environmentId }
}

export async function callAuthority<TResult>(
  authority: AutomationAuthorityRef,
  method: RpcMethodName,
  params: unknown,
  pinnedRuntimeId?: string
): Promise<TResult> {
  return await callRuntimeRpc<TResult>(runtimeTarget(authority), method, params, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    // Why: a same-id re-pair must invalidate this request instead of retargeting it.
    ...(authority.kind === 'runtime'
      ? { expectedEnvironmentPairingRevision: authority.pairingRevision }
      : {}),
    ...(pinnedRuntimeId ? { expectedEnvironmentRuntimeId: pinnedRuntimeId } : {})
  })
}
