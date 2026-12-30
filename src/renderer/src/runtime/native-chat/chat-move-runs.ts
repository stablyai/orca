import type {
  ChatMoveResult,
  ChatMoveStartParams
} from '#shared/rpc-contract/chat-move/chat-move-start'
import { subscribeRuntimeRpc } from '../rpc/subscriptions/runtime-rpc-subscribe'

/** One request to move a chat, or to ask where it is; without `result` it still runs. */
export type ChatMoveRun = { params: ChatMoveStartParams; result?: ChatMoveResult }

// By source session, outside the pane: a move goes on while another chat is shown.
const runs = new Map<string, ChatMoveRun>()
const listeners = new Set<() => void>()

function setRun(sessionId: string, run: ChatMoveRun): void {
  runs.set(sessionId, run)
  listeners.forEach((listener) => listener())
}

export const readChatMoveRun = (sessionId: string) => runs.get(sessionId)

export function subscribeChatMoveRuns(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Forgets an answer; a request that still runs stays. */
export function clearChatMoveRun(sessionId: string): void {
  if (runs.get(sessionId)?.result) {
    runs.delete(sessionId)
    listeners.forEach((listener) => listener())
  }
}

/** Asks this computer's Orca, which runs every move. One request per chat at a time. */
export async function runChatMove(params: ChatMoveStartParams): Promise<void> {
  const { sessionId } = params
  const current = runs.get(sessionId)
  if (current && !current.result) {
    return
  }
  setRun(sessionId, { params })
  const { promise, resolve } = Promise.withResolvers<ChatMoveResult>()
  const failed = () => resolve({ state: 'failed', reason: 'invalid' })
  const stream = subscribeRuntimeRpc({ kind: 'local' }, 'chatMove.start', params, {
    onEvent: (frame) => {
      if (frame !== 'checking') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers, and its last frame is the result.
        resolve(frame as ChatMoveResult)
      }
    },
    onError: failed,
    onClose: failed
  })
  stream.catch(failed)
  setRun(sessionId, { params, result: await promise })
  void stream.then(({ unsubscribe }) => unsubscribe(), failed)
}
