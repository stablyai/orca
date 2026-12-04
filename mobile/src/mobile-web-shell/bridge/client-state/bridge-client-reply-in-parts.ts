import {
  RUNTIME_RPC_CALL_IN_PARTS_METHOD,
  RUNTIME_RPC_REPLY_IN_PARTS_CODE
} from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { projectMobileRpcRequestParams } from '../../../transport/rpc/mobile-rpc-request-projection'
import { readMobileStagedReply } from '../../../transport/rpc/rpc-staged-reply-read'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'

type BridgeSendRequest = (...args: [string, unknown?, SendRequestOptions?]) => Promise<RpcResponse>

// Why: the app hands the page one reply of at most 8 MiB, a limit fixed in each released app. A desktop
// with thousands of workspaces lists more, so the page reads these replies from the desktop in parts.
const METHODS_READ_IN_PARTS: ReadonlySet<string> = new Set(['worktree.ps'])

const STAGED_REPLY_GONE_CODE = 'not_found'

/** Sends a request whose reply may outgrow the app's hand-off, reading a large reply in parts. */
export function createBridgeReplyInParts(send: BridgeSendRequest): {
  sendRequest: BridgeSendRequest
  /** The desktop behind the page may have changed, so ask it again whether it answers in parts. */
  connectionChanged: () => void
} {
  let desktopAnswersInParts = true

  function sendInParts(
    args: [string, unknown?, SendRequestOptions?],
    restarted: boolean
  ): Promise<RpcResponse> {
    const [method, params, options] = args
    // Sent before any await: a call made before the page has a session still throws to its caller.
    const first = send(
      RUNTIME_RPC_CALL_IN_PARTS_METHOD,
      // The app adds these fields by method name, which the wrapped request hides from it.
      { method, params: projectMobileRpcRequestParams(method, params) },
      options
    )
    return readReply(first, args, restarted)
  }

  async function readReply(
    pending: Promise<RpcResponse>,
    args: [string, unknown?, SendRequestOptions?],
    restarted: boolean
  ): Promise<RpcResponse> {
    const first = await pending
    if (first.ok) {
      return first
    }
    if (first.error.code !== RUNTIME_RPC_REPLY_IN_PARTS_CODE) {
      // An older desktop: ask the way every desktop answers, in one reply.
      if (isMobileMethodUnavailableError(first.error.code, first.error.message)) {
        desktopAnswersInParts = false
        return send(...args)
      }
      return first
    }
    let replyGone = false
    const reply = await readMobileStagedReply(
      first,
      {
        sendRequest: async (...partArgs) => {
          const part = await send(...partArgs)
          replyGone ||= !part.ok && part.error.code === STAGED_REPLY_GONE_CODE
          return part
        }
      },
      args[2],
      RUNTIME_RPC_REPLY_IN_PARTS_CODE
    )
    // The desktop frees a kept reply when the connection drops or the read stalls; ask once more.
    return replyGone && !restarted ? sendInParts(args, true) : reply
  }

  return {
    sendRequest: (...args) =>
      desktopAnswersInParts && METHODS_READ_IN_PARTS.has(args[0])
        ? sendInParts(args, false)
        : send(...args),
    connectionChanged: () => {
      desktopAnswersInParts = true
    }
  }
}
