import {
  QuiboRunAgentsSwitchSchema,
  type QuiboRunAgentsSwitch
} from '../../../../shared/quibo/run-agents-switch'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

async function runAgentsRpc(
  target: RuntimeClientTarget,
  method: 'quibo.getRunAgents' | 'quibo.setRunAgents',
  args: { orgName: string; enabled?: boolean; password?: string },
  timeoutMs: number
): Promise<QuiboRunAgentsSwitch> {
  try {
    return QuiboRunAgentsSwitchSchema.parse(
      await callRuntimeRpc<unknown>(target, method, args, { timeoutMs })
    )
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { status: 'needs-update', part: 'computer' }
      : { status: 'unavailable', error: '' }
  }
}

export const getQuiboRunAgentsRpc = (
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboRunAgentsSwitch> => runAgentsRpc(target, 'quibo.getRunAgents', { orgName }, 15_000)

/** Only this computer's own window may ask, with the password of its user. */
export const setQuiboRunAgentsRpc = (
  orgName: string,
  enabled: boolean,
  password: string
): Promise<QuiboRunAgentsSwitch> =>
  runAgentsRpc({ kind: 'local' }, 'quibo.setRunAgents', { orgName, enabled, password }, 60_000)
