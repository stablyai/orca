import type * as rpc from '#shared/rpc-contract/chat-move/chat-move-start'
import { subscribeRuntimeRpc } from '../rpc/subscriptions/runtime-rpc-subscribe'

type ChatMoveRun = { params: rpc.ChatMoveStartParams; result?: rpc.ChatMoveResult }
const [runs, listeners] = [new Map<string, ChatMoveRun>(), new Set<() => void>()]
const notify = () => listeners.forEach((listener) => listener())
export const readChatMoveRun = (sessionId: string) => runs.get(sessionId)
export const subscribeChatMoveRuns = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function clearChatMoveRun(sessionId: string): void {
  if (runs.get(sessionId)?.result) {
    runs.delete(sessionId)
    notify()
  }
}
export async function runChatMove(params: rpc.ChatMoveStartParams): Promise<void> {
  const { sessionId } = params
  if (runs.get(sessionId) && !runs.get(sessionId)?.result) {
    return
  }
  runs.set(sessionId, { params })
  notify()
  const { promise, resolve } = Promise.withResolvers<rpc.ChatMoveResult>()
  const failed = () => resolve({ state: 'failed', reason: 'invalid' })
  const stream = subscribeRuntimeRpc({ kind: 'local' }, 'chatMove.start', params, {
    onEvent: (frame) => {
      if (frame !== 'checking') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers, and its last frame is the result.
        resolve(frame as rpc.ChatMoveResult)
      }
    },
    onError: failed,
    onClose: failed
  })
  stream.catch(failed)
  runs.set(sessionId, { params, result: await promise })
  notify()
  void stream.then(({ unsubscribe }) => unsubscribe(), failed)
}
