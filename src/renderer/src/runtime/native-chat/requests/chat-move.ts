import type {
  ChatMoveResult,
  ChatMoveStartParams
} from '#shared/rpc-contract/chat-move/chat-move-start'
import { subscribeRuntimeRpc } from '../../rpc/subscriptions/runtime-rpc-subscribe'

/** Asks this computer's Orca, which runs every move, and waits for how it ended. */
export async function requestChatMove(params: ChatMoveStartParams): Promise<ChatMoveResult> {
  const { promise, resolve } = Promise.withResolvers<ChatMoveResult>()
  const failed = () => resolve({ state: 'failed', reason: 'invalid' })
  const stream = await subscribeRuntimeRpc({ kind: 'local' }, 'chatMove.start', params, {
    onEvent: (frame) => {
      if (frame !== 'checking') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers, and its last frame is the result.
        resolve(frame as ChatMoveResult)
      }
    },
    onError: failed,
    onClose: failed
  })
  return promise.finally(() => stream.unsubscribe())
}
