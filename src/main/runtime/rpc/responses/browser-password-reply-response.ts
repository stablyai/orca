import { scrubBrowserPasswordReply } from '../../../browser-passwords/browser-password-agent-reply-scrub'
import type { RpcEnvelopeMeta, RpcRequest, RpcResponse, RpcSuccess } from '../core'
import { successResponse } from './rpc-response'

/**
 * A `browser.*` reply, success or error, with every password `orca browser login` filled replaced by
 * `[redacted]`. The agent-browser path is scrubbed earlier too; this also covers what skips it (CDP
 * commands, tab titles and URLs, clipboard, dialogs, error text) for the local CLI, bots, a paired
 * device using this desktop's browser and client page automation alike.
 *
 * Only what the command answered is scrubbed: the result, or the error's message and data. The
 * envelope (id, ok, streaming, _meta, error code) is Orca's own, and a client matching replies by id
 * would reject one whose id a password happened to be part of.
 */
export function scrubBrowserPasswordRpcResponse<R extends RpcResponse>(
  method: string,
  response: R
): R {
  if (!method.startsWith('browser.')) {
    return response
  }
  if (response.ok) {
    const result = scrubBrowserPasswordReply(response.result)
    return result === response.result ? response : { ...response, result }
  }
  const { error } = response
  const message = scrubBrowserPasswordReply(error.message)
  const data = scrubBrowserPasswordReply(error.data)
  if (message === error.message && data === error.data) {
    return response
  }
  return { ...response, error: { ...error, message, ...(data === undefined ? {} : { data }) } }
}

/** `successResponse` for a dispatched call, with a `browser.*` result scrubbed as above. */
export function scrubbedSuccessResponse(
  request: Pick<RpcRequest, 'id' | 'method'>,
  meta: RpcEnvelopeMeta,
  result: unknown
): RpcSuccess {
  return scrubBrowserPasswordRpcResponse(request.method, successResponse(request.id, meta, result))
}
