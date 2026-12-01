import { ZCODE_RESET_CREDIT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'

export function hostSupportsZcodeResetCredit(environmentId: string): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(environmentId, ZCODE_RESET_CREDIT_RUNTIME_CAPABILITY)
}

/** The owning host persists the attempt key; never retry a remote mutation through local IPC. */
export async function consumeHostZcodeResetCredit(
  environmentId: string,
  resetType: 'FIVE_HOUR' | 'WEEK',
  expectedScope: string
): Promise<void> {
  await callRuntimeRpc(
    { kind: 'environment', environmentId },
    'accounts.consumeZcodeResetCredit',
    { resetType, expectedScope },
    { timeoutMs: 90_000 }
  )
}
