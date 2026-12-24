import {
  QuiboTicketCommentsSchema,
  type QuiboTicketComments
} from '../../../../shared/quibo/ticket-comments'
import {
  QuiboTicketStepsSchema,
  type QuiboTicketSteps
} from '../../../../shared/quibo/ticket-steps'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type {
  QuiboGetTicketCommentsArgs,
  QuiboGetTicketStepsArgs
} from '../../../../shared/rpc-contract/quibo/control-room-params'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

const READ_TIMEOUT = { timeoutMs: 12_000, background: true }

const failed = (error: unknown): { status: 'needs-update' | 'unavailable' } => ({
  status: hasRuntimeRpcErrorCode(error, 'method_not_found') ? 'needs-update' : 'unavailable'
})

export async function getQuiboTicketStepsRpc(
  target: RuntimeClientTarget,
  args: QuiboGetTicketStepsArgs
): Promise<QuiboTicketSteps> {
  try {
    return QuiboTicketStepsSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getTicketSteps', args, READ_TIMEOUT)
    )
  } catch (error) {
    return failed(error)
  }
}

export async function getQuiboTicketCommentsRpc(
  target: RuntimeClientTarget,
  args: QuiboGetTicketCommentsArgs
): Promise<QuiboTicketComments> {
  try {
    return QuiboTicketCommentsSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getTicketComments', args, READ_TIMEOUT)
    )
  } catch (error) {
    return failed(error)
  }
}
