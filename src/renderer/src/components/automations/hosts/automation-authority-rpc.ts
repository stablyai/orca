import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type {
  AutomationDefinitionVersion,
  AutomationOwnerPrecondition
} from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { REQUEST_TIMEOUT_MS } from './automation-capability-probe'

export function callAutomationAuthority<TResult>(
  authority: AutomationAuthorityRef,
  method: string,
  params: unknown
): Promise<TResult> {
  const target: RuntimeClientTarget =
    authority.kind === 'desktop'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: authority.environmentId }
  return callRuntimeRpc<TResult>(target, method, params, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    // A same-ID re-pair invalidates the request instead of retargeting it.
    ...(authority.kind === 'runtime'
      ? { expectedEnvironmentPairingRevision: authority.pairingRevision }
      : {})
  })
}

export function commitAutomationMove(
  authority: AutomationAuthorityRef,
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  expectedDefinition: AutomationDefinitionVersion,
  action: 'verify' | 'delete' | 'enable'
): Promise<{ automation?: Automation; removed?: boolean }> {
  return callAutomationAuthority(authority, 'automation.commitMove', {
    id,
    expectedOwner,
    expectedDefinition,
    action
  })
}
