import { rpcCallerOperationKey } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'

/** The asking window or connection, and the request it names, if any: cancelling with one drops
 *  only that request, so trays and Settings in one window don't end each other's checks. */
export function problemsClient(context: RpcContext, requestId?: string): string {
  const client =
    context.connectionId ??
    (context.caller ? rpcCallerOperationKey(context.caller) : 'unidentified')
  return requestId ? `${client}\0${requestId}` : client
}
