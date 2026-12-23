import { QuiboAutoStartSchema, type QuiboAutoStart } from '../../../../shared/quibo/auto-start'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

const TIMEOUT = { timeoutMs: 15_000 }

async function autoStartRpc(
  target: RuntimeClientTarget,
  method: 'quibo.getAutoStart' | 'quibo.setAutoStart',
  args: { orgName: string; enabled?: boolean }
): Promise<QuiboAutoStart> {
  try {
    return QuiboAutoStartSchema.parse(await callRuntimeRpc<unknown>(target, method, args, TIMEOUT))
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { status: 'needs-update', part: 'computer' }
      : { status: 'unavailable', error: '' }
  }
}

export const getQuiboAutoStartRpc = (
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboAutoStart> => autoStartRpc(target, 'quibo.getAutoStart', { orgName })

export const setQuiboAutoStartRpc = (
  target: RuntimeClientTarget,
  orgName: string,
  enabled: boolean
): Promise<QuiboAutoStart> => autoStartRpc(target, 'quibo.setAutoStart', { orgName, enabled })
