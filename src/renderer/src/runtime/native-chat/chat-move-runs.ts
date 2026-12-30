import type {
  ChatMoveResult,
  ChatMoveStartParams
} from '#shared/rpc-contract/chat-move/chat-move-start'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { getStructuredAgentSessionStatusFeed } from './status/structured-agent-session-status-feed'
import { subscribeRuntimeRpc } from '../rpc/subscriptions/runtime-rpc-subscribe'

/** One request to move a chat, or to ask where it is; without `result` it still runs. */
export type ChatMoveRun = {
  params: ChatMoveStartParams
  /** The agent was at work when the move began, which stops it. */
  working?: boolean
  result?: ChatMoveResult
}

// By source session, outside the pane: a move goes on while another chat is shown.
const runs = new Map<string, ChatMoveRun>()
const listeners = new Set<() => void>()
let movingWork: ReadonlySet<string> = new Set()

function setRun(sessionId: string, run: ChatMoveRun | undefined): void {
  if (run) {
    runs.set(sessionId, run)
  } else {
    runs.delete(sessionId)
  }
  const next = [...runs.values()].filter((run) => run.working && !run.result)
  if (next.length > 0 || movingWork.size > 0) {
    movingWork = new Set(next.map((run) => run.params.sessionId))
  }
  listeners.forEach((listener) => listener())
}

/** Chats on their way that were at work: they stop for the move, not for the person. */
export const readMovingWork = () => movingWork

export const readChatMoveRun = (sessionId: string) => runs.get(sessionId)

export function subscribeChatMoveRuns(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Forgets an answer; a request that still runs stays. */
export function clearChatMoveRun(sessionId: string): void {
  if (runs.get(sessionId)?.result) {
    setRun(sessionId, undefined)
  }
}

/** Asks this computer's Orca, or the one the chat is on; the last frame is the answer. */
export async function askChatMove<T>(
  method: 'chatMove.start' | 'chatMove.check' | 'chatMove.step',
  params: unknown,
  signal?: AbortSignal,
  target: RuntimeClientTarget = { kind: 'local' }
): Promise<T | { state: 'failed'; reason: 'invalid' }> {
  const failure = { state: 'failed', reason: 'invalid' } as const
  const { promise, resolve } = Promise.withResolvers<T | typeof failure>()
  const failed = () => resolve(failure)
  const stream = subscribeRuntimeRpc(target, method, params, {
    onEvent: (frame) => {
      if (frame !== 'checking') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both ends share this contract, and the last frame is the result.
        resolve(frame as T)
      }
    },
    onError: failed,
    onClose: failed
  })
  stream.catch(failed)
  signal?.addEventListener('abort', failed, { once: true })
  const answer = await promise
  void stream.then(({ unsubscribe }) => unsubscribe(), failed)
  return answer
}

/** This computer's Orca runs every move. One request per chat at a time. */
export async function runChatMove(params: ChatMoveStartParams): Promise<void> {
  const { sessionId } = params
  const current = runs.get(sessionId)
  if (current && !current.result) {
    return
  }
  const target: RuntimeClientTarget = params.from
    ? { kind: 'environment', environmentId: params.from }
    : { kind: 'local' }
  const chat = getStructuredAgentSessionStatusFeed(target).getSnapshot().get(sessionId)
  const working = params.action === 'start' && chat?.status === 'working'
  setRun(sessionId, { params, working })
  const result = await askChatMove<ChatMoveResult>('chatMove.start', params)
  setRun(sessionId, { params, result })
}
