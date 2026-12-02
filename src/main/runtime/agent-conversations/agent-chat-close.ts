import type {
  AgentCloseResult,
  BotChatCloseResult,
  ChatCloseSkipReason
} from '../../../shared/agent-conversations/agent-chat-close-result'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { RpcContext } from '../rpc/core'
import { chatCloser, type Caller, type Expectation } from './agent-chat-closer'

export async function closeFinishedAgentChats(
  context: RpcContext,
  params: Caller & { olderThanMs: number }
): Promise<AgentCloseResult> {
  const closer = chatCloser(context, params, false)
  const before = Date.now() - params.olderThanMs
  const result: AgentCloseResult = { candidates: 0, closed: 0, skipped: 0, skippedByReason: {} }
  const skip = (reason: ChatCloseSkipReason) => {
    result.skipped++
    result.skippedByReason[reason] = (result.skippedByReason[reason] ?? 0) + 1
  }
  for (const id of closer.visibleIds()) {
    const current = closer.inspect(id, { before })
    if ('reason' in current) {
      skip(current.reason)
      continue
    }
    // A mutating call asks inside `close`, right before the write; only a probe asks here.
    const draft = params.probe ? await closer.draftSkip(id, current) : null
    if (draft) {
      skip(draft)
      continue
    }
    result.candidates++
    const reason = params.probe ? null : await closer.close(id, current, before)
    if (reason === 'closed') {
      result.closed++
    } else if (reason) {
      skip(reason)
    }
  }
  return result
}

export async function closeFinishedBotChat(
  context: RpcContext,
  params: Caller & Expectation & { sessionId: OrcaSessionId }
): Promise<BotChatCloseResult> {
  const closer = chatCloser(context, params, true)
  const id = closer.resolve(params.sessionId)
  const current = closer.inspect(id, params)
  const sessionId = params.sessionId
  if ('reason' in current) {
    return { sessionId, ...current }
  }
  const draft = params.probe ? await closer.draftSkip(id, current) : null
  if (draft) {
    return { sessionId, paneId: current.expected.tabId, reason: draft }
  }
  return {
    sessionId,
    paneId: current.expected.tabId,
    reason: params.probe ? 'candidate' : await closer.close(id, current)
  }
}
