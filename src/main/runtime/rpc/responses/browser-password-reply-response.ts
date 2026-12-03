import { scrubBrowserPasswordReply } from '../../../browser-passwords/browser-password-agent-reply-scrub'
import type { RpcResponse } from '../core'

/**
 * A `browser.*` reply, success or error, with every password `orca browser login` filled replaced by
 * `[redacted]`. The agent-browser path is scrubbed earlier too; this also covers what skips it (CDP
 * commands, tab titles and URLs, clipboard, dialogs, error text) for the local CLI, bots, a paired
 * device using this desktop's browser and client page automation alike.
 */
export function scrubBrowserPasswordRpcResponse<R extends RpcResponse>(
  method: string,
  response: R
): R {
  return method.startsWith('browser.') ? scrubBrowserPasswordReply(response) : response
}
