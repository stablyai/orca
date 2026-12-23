import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  QuiboCreateTicketResultSchema,
  type QuiboCreateTicketResult
} from '../../../../shared/quibo/create-ticket-result'
import type { QuiboCreateTicketArgs } from '../../../../shared/rpc-contract/quibo/control-room-params'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

const WRITE_TIMEOUT = { timeoutMs: 15_000 }

export async function createQuiboTicketRpc(
  target: RuntimeClientTarget,
  args: QuiboCreateTicketArgs
): Promise<QuiboCreateTicketResult | { ok: false; needsUpdate: true }> {
  try {
    return QuiboCreateTicketResultSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.createTicket', args, WRITE_TIMEOUT)
    )
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { ok: false, needsUpdate: true }
      : { ok: false, unconfirmed: true }
  }
}
