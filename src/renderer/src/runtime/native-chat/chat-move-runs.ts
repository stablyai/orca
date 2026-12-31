import type * as rpc from '#shared/rpc-contract/chat-move/chat-move-start'
import { subscribeRuntimeRpc } from '../rpc/subscriptions/runtime-rpc-subscribe'

type ChatMoveRun = { params: rpc.ChatMoveStartParams; result?: rpc.ChatMoveResult }
const [runs, listeners] = [new Map<string, ChatMoveRun>(), new Set<() => void>()]
const notify = () => listeners.forEach((fn) => fn())
export const readChatMoveRun = (sessionId: string) => runs.get(sessionId)
export const subscribeChatMoveRuns = (fn: () => void) => (
  listeners.add(fn),
  () => listeners.delete(fn)
)
export const clearChatMoveRun = (id: string) =>
  runs.get(id)?.result ? (runs.delete(id), notify()) : undefined
export async function runChatMove(params: rpc.ChatMoveStartParams): Promise<void> {
  const { sessionId } = params
  if (runs.get(sessionId) && !runs.get(sessionId)?.result) {
    return
  }
  runs.set(sessionId, { params })
  notify()
  const { promise, resolve } = Promise.withResolvers<rpc.ChatMoveResult>()
  const failed = () => resolve({ state: 'failed', reason: 'invalid' })
  const onEvent = (frame: unknown) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers, and its last frame is the result.
    frame === 'checking' ? undefined : resolve(frame as rpc.ChatMoveResult)
  const handlers = { onEvent, onError: failed, onClose: failed }
  const stream = subscribeRuntimeRpc({ kind: 'local' }, 'chatMove.start', params, handlers)
  stream.catch(failed)
  runs.set(sessionId, { params, result: await promise })
  notify()
  void stream.then(({ unsubscribe }) => unsubscribe(), failed)
}
