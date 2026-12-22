import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  QuiboPostDiagramsResultSchema,
  QuiboTicketChangesSchema,
  QuiboTicketDiagramsStateSchema,
  type QuiboPostDiagramsResult,
  type QuiboTicketChanges,
  type QuiboTicketDiagramsState
} from '../../../../shared/quibo/ticket-changes'
import type {
  QuiboGetTicketChangesArgs,
  QuiboGetTicketDiagramsArgs,
  QuiboMakeTicketDiagramsArgs,
  QuiboPostTicketDiagramsArgs
} from '../../../../shared/rpc-contract/quibo/control-room-params'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

const READ_TIMEOUT = { timeoutMs: 60_000, background: true }
const WRITE_TIMEOUT = { timeoutMs: 15_000 }
/** Finding the earlier comment and writing it are several GitHub requests. */
const POST_TIMEOUT = { timeoutMs: 90_000 }

export async function getTicketChangesRpc(
  target: RuntimeClientTarget,
  args: QuiboGetTicketChangesArgs
): Promise<QuiboTicketChanges> {
  try {
    return QuiboTicketChangesSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getTicketChanges', args, READ_TIMEOUT)
    )
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { status: 'needs-update' }
      : { status: 'unavailable', error: error instanceof Error ? error.message : String(error) }
  }
}

export async function getTicketDiagramsRpc(
  target: RuntimeClientTarget,
  args: QuiboGetTicketDiagramsArgs
): Promise<QuiboTicketDiagramsState> {
  return QuiboTicketDiagramsStateSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.getTicketDiagrams', args, READ_TIMEOUT)
  )
}

export async function makeTicketDiagramsRpc(
  target: RuntimeClientTarget,
  args: QuiboMakeTicketDiagramsArgs
): Promise<QuiboTicketDiagramsState> {
  return QuiboTicketDiagramsStateSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.makeTicketDiagrams', args, WRITE_TIMEOUT)
  )
}

export async function postTicketDiagramsRpc(
  target: RuntimeClientTarget,
  args: QuiboPostTicketDiagramsArgs
): Promise<QuiboPostDiagramsResult> {
  return QuiboPostDiagramsResultSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.postTicketDiagrams', args, POST_TIMEOUT)
  )
}
