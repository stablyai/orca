import {
  QuiboTicketStepsSchema,
  type QuiboTicketSteps
} from '../../../../shared/quibo/ticket-steps'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { QuiboGetTicketStepsArgs } from '../../../../shared/rpc-contract/quibo/control-room-params'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

const READ_TIMEOUT = { timeoutMs: 12_000, background: true }

export async function getQuiboTicketStepsRpc(
  target: RuntimeClientTarget,
  args: QuiboGetTicketStepsArgs
): Promise<QuiboTicketSteps> {
  try {
    return QuiboTicketStepsSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getTicketSteps', args, READ_TIMEOUT)
    )
  } catch (error) {
    return {
      status: hasRuntimeRpcErrorCode(error, 'method_not_found') ? 'needs-update' : 'unavailable'
    }
  }
}
