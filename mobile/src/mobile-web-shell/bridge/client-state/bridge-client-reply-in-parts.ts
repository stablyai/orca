import {
  RUNTIME_RPC_CALL_IN_PARTS_METHOD,
  RUNTIME_RPC_REPLY_IN_PARTS_CODE
} from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { isLogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { projectMobileRpcRequestParams } from '../../../transport/rpc/mobile-rpc-request-projection'
import { hasWorktreePsPage } from '../../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import { readMobileStagedReply } from '../../../transport/rpc/rpc-staged-reply-read'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'

type BridgeSendRequest = (...args: [string, unknown?, SendRequestOptions?]) => Promise<RpcResponse>

// Why: the app hands the page one reply of at most 8 MiB, a limit fixed in each released app. A desktop
// with thousands of workspaces lists more, so the page reads these replies from the desktop in parts.
// Only reads that are safe to run twice belong here: an older desktop, a switch of connection path
// and a freed reply each make the page ask again.
const METHODS_READ_IN_PARTS: ReadonlySet<string> = new Set(['worktree.ps'])

// A desktop without the method names it in its refusal; a refusal of the wrapped request is the answer.
function predatesReadingInParts(error: { code: string; message: string }): boolean {
  return (
    isMobileMethodUnavailableError(error.code, error.message) &&
    error.message.includes(RUNTIME_RPC_CALL_IN_PARTS_METHOD)
  )
}

/** Sends a request whose reply may outgrow the app's hand-off, reading a large reply in parts. */
export function createBridgeReplyInParts(
  send: BridgeSendRequest,
  isConnected: () => boolean
): {
  sendRequest: BridgeSendRequest
  /** The desktop behind the page may have changed, so ask it again whether it answers in parts. */
  connectionChanged: () => void
} {
  let desktopAnswersInParts = true

  function sendInParts(
    method: string,
    params: unknown,
    options: SendRequestOptions | undefined
  ): Promise<RpcResponse> {
    // One time limit covers the request, its parts and a second ask: none extends the caller's.
    const deadline = options?.timeoutMs === undefined ? undefined : Date.now() + options.timeoutMs
    // The caller's check before sending runs once, for the first request.
    const { beforeSend: _ranOnce, ...later } = options ?? {}
    // Options for a request after the first. The clock is read once: when the caller's time is up
    // this throws, so nothing more is sent, and a wait for a reconnect counts against the time left.
    const timeLeft = (): SendRequestOptions | undefined => {
      if (deadline === undefined) {
        return options && later
      }
      const timeoutMs = deadline - Date.now()
      if (timeoutMs <= 0) {
        throw new Error(`Request timed out: ${method}`)
      }
      return { ...later, timeoutMs, budgetSpansConnect: true }
    }
    const gaveUp = (): boolean => options?.signal?.aborted === true
    const ask = (asked: SendRequestOptions | undefined): Promise<RpcResponse> =>
      send(
        RUNTIME_RPC_CALL_IN_PARTS_METHOD,
        // The app adds these fields by method name, which the wrapped request hides from it.
        { method, params: projectMobileRpcRequestParams(method, params) },
        asked
      )

    async function readReply(pending: Promise<RpcResponse>, again: boolean): Promise<RpcResponse> {
      const first = await pending
      if (first.ok) {
        return first
      }
      const inParts = first.error.code === RUNTIME_RPC_REPLY_IN_PARTS_CODE
      if (!inParts && !predatesReadingInParts(first.error)) {
        return first
      }
      const left = timeLeft()
      if (!inParts) {
        // An older desktop: ask the way every desktop answers, in one reply.
        desktopAnswersInParts = false
        return send(method, params, left)
      }
      let replyGone = false
      let reply: RpcResponse
      try {
        reply = await readMobileStagedReply(
          first,
          {
            sendRequest: async (...partArgs) => {
              const part = await send(...partArgs)
              replyGone ||= !part.ok && part.error.code === 'not_found'
              return part
            }
          },
          left,
          RUNTIME_RPC_REPLY_IN_PARTS_CODE
        )
      } catch (error) {
        // The app moved to another connection path under a part request and is connected on it, so
        // the request is asked there. A dropped connection, a timeout and a closing page go to the
        // caller: the list is read again once the app reconnects.
        if (again || !isLogicalClientCutoverError(error) || !isConnected() || gaveUp()) {
          throw error
        }
        return readReply(ask(timeLeft()), true)
      }
      // The desktop frees a reply nobody reads for a while, or whose socket closed; ask once more.
      return replyGone && !again && !gaveUp() ? readReply(ask(timeLeft()), true) : reply
    }

    // Sent before any await: a call made before the page has a session still throws to its caller.
    return readReply(ask(options), false)
  }

  return {
    sendRequest: (method, params, options) =>
      desktopAnswersInParts && METHODS_READ_IN_PARTS.has(method) && !hasWorktreePsPage(params)
        ? sendInParts(method, params, options)
        : send(method, params, options),
    connectionChanged: () => {
      desktopAnswersInParts = true
    }
  }
}
