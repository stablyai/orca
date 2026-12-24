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
  args: { orgName: string; enabled?: boolean },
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

/** Waits for the system's prompt, which stays open for a minute. Only this computer's window may ask. */
export const setQuiboRunAgentsRpc = (
  orgName: string,
  enabled: boolean
): Promise<QuiboRunAgentsSwitch> =>
  runAgentsRpc({ kind: 'local' }, 'quibo.setRunAgents', { orgName, enabled }, 100_000)
