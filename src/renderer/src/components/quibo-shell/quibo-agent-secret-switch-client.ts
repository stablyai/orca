import {
  QuiboAgentSecretSwitchSchema,
  type QuiboAgentSecretSwitch
} from '../../../../shared/quibo/agent-secret-switch'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

async function switchRpc(
  target: RuntimeClientTarget,
  method: 'quibo.getAgentSecretSwitch' | 'quibo.setAgentSecretSwitch',
  args: { orgName: string; enabled?: boolean },
  timeoutMs: number
): Promise<QuiboAgentSecretSwitch> {
  try {
    return QuiboAgentSecretSwitchSchema.parse(
      await callRuntimeRpc<unknown>(target, method, args, { timeoutMs })
    )
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { status: 'needs-update', part: 'computer' }
      : { status: 'unavailable', error: '' }
  }
}

export const getAgentSecretSwitchRpc = (
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboAgentSecretSwitch> =>
  switchRpc(target, 'quibo.getAgentSecretSwitch', { orgName }, 15_000)

/** Longer, because turning it on makes one real call for every repository. */
export const setAgentSecretSwitchRpc = (
  target: RuntimeClientTarget,
  orgName: string,
  enabled: boolean
): Promise<QuiboAgentSecretSwitch> =>
  switchRpc(target, 'quibo.setAgentSecretSwitch', { orgName, enabled }, 180_000)
