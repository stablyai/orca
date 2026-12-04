import {
  RUNTIME_RPC_CALL_IN_PARTS_METHOD,
  RUNTIME_RPC_REPLY_IN_PARTS_CODE
} from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { isLogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { projectMobileRpcRequestParams } from '../../../transport/rpc/mobile-rpc-request-projection'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import { readMobileStagedReply } from '../../../transport/rpc/rpc-staged-reply-read'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { BridgeReplyRefusedError } from './bridge-client-errors'

type BridgeSendRequest = (...args: [string, unknown?, SendRequestOptions?]) => Promise<RpcResponse>

// Why: the app hands the page one reply of at most 8 MiB, a limit fixed in each released app. A desktop
// with thousands of workspaces lists more, so the page reads these replies from the desktop in parts.
// Only reads that are safe to run twice belong here: an older desktop, a dropped connection and a
// freed reply each make the page ask again.
const METHODS_READ_IN_PARTS: ReadonlySet<string> = new Set(['worktree.ps'])

const STAGED_REPLY_GONE_CODE = 'not_found'

// A part request lost to a dropped connection or a switch of connection path. The page's own
// refusal to read a reply is also marked delivery-unknown, but asking again would get the same reply.
function wasInterrupted(error: unknown): boolean {
  return (
    !(error instanceof BridgeReplyRefusedError) &&
    (isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error))
  )
}

// A desktop without the method names it in its refusal; a refusal of the wrapped request is the answer.
function predatesReadingInParts(error: { code: string; message: string }): boolean {
  return (
    isMobileMethodUnavailableError(error.code, error.message) &&
    error.message.includes(RUNTIME_RPC_CALL_IN_PARTS_METHOD)
  )
}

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
      if (!predatesReadingInParts(first.error)) {
        return first
      }
      // An older desktop: ask the way every desktop answers, in one reply.
      desktopAnswersInParts = false
      const [method, params, options] = args
      // The caller's check before sending already ran for this request.
      const { beforeSend: _alreadyRan, ...asked } = options ?? {}
      return send(method, params, options && asked)
    }
    let replyGone = false
    let reply: RpcResponse
    try {
      reply = await readMobileStagedReply(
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
    } catch (error) {
      // The connection dropped under a part request, so the desktop freed the reply with that socket.
      // The request is asked once more; the app holds it until it is connected again.
      if (restarted || !wasInterrupted(error) || args[2]?.signal?.aborted) {
        throw error
      }
      return sendInParts(args, true)
    }
    // The desktop also frees a reply nobody reads for a while; ask once more.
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
