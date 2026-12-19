import { readRuntimeRpcStagedReply } from '../../../../src/shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import type { RuntimeRpcResponse } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  type RuntimeRpcStagedReplyPart
} from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import type { RpcFailure, RpcResponse } from './rpc-wire-types'
import type { SendRequestOptions, UnvalidatedRpcRequestPort } from './unvalidated-rpc-request-port'

// Why: the phone holds the joined reply and its parse at once; a larger one is refused, not risked.
export const MOBILE_STAGED_REPLY_MAX_CHARS = 32 * 1024 * 1024

/**
 * Swaps a `reply_staged` answer for the reply it names, read in parts on the session that answered:
 * a desktop with thousands of workspaces lists more than one 4 MB reply carries.
 */
export function readMobileStagedReply(
  response: RpcResponse,
  session: UnvalidatedRpcRequestPort,
  options: SendRequestOptions | undefined,
  /** `reply_in_parts` for a page that asked to read the parts itself. */
  code: string = RUNTIME_RPC_REPLY_STAGED_CODE
): RpcResponse | Promise<RpcResponse> {
  // Other replies pass straight through, with no extra promise.
  if (response.ok || response.error.code !== code) {
    return response
  }
  return readStagedParts(response, session, options, code).catch((error: unknown) => {
    // Even an unsent part request follows a completed original request.
    throw markRpcDeliveryUnknown(error instanceof Error ? error : new Error(String(error)))
  })
}

async function readStagedParts(
  response: RpcFailure,
  session: UnvalidatedRpcRequestPort,
  options: SendRequestOptions | undefined,
  code: string
): Promise<RpcResponse> {
  // The parts share one budget, so a many-part reply can't outlast the caller's timeout per part.
  const deadline = options?.timeoutMs === undefined ? undefined : Date.now() + options.timeoutMs
  const partOptions = (): SendRequestOptions => ({
    ...(options?.signal ? { signal: options.signal } : {}),
    // A caller that fails instead of waiting for a reconnect says so for every part too.
    ...(options?.failWhenDisconnected ? { failWhenDisconnected: true } : {}),
    ...(deadline === undefined
      ? {}
      : { timeoutMs: Math.max(1, deadline - Date.now()), budgetSpansConnect: true })
  })
  const read = await readRuntimeRpcStagedReply<unknown>(
    response,
    async (params) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader checks each part's text before using it.
      (await session.sendRequest(
        RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
        params,
        partOptions()
      )) as RuntimeRpcResponse<RuntimeRpcStagedReplyPart>,
    // One-frame replies parse without a structure budget too; the length cap bounds this one.
    { parse: (text) => JSON.parse(text), maxLength: MOBILE_STAGED_REPLY_MAX_CHARS, code }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader validated the envelope; this is the same wire shape a one-frame reply has.
  return read as RpcResponse
}
