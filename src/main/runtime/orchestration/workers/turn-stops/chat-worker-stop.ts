import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { WorkerRest } from './worker-presence-report'

type ChatStop = {
  sessionId: string
  /** The turn or prompt: one rest, however often it is seen. */
  stopKey: string
  reason: WorkerRest['reason']
  awaitsReply?: boolean
  /** A prompt event's journal item id. */
  promptId?: string
  /** The turn that ended, unless a prompt stopped it. */
  turnId?: string
}

/** Failures already escalate as chat errors; a stopped or replaced turn is the user's own doing. */
export function chatStop(event: AgentSessionTurnCompletionEvent): ChatStop | null {
  if (event.type === 'prompt') {
    const { sessionId, promptId } = event.prompt
    return { sessionId, stopKey: `prompt:${promptId}`, reason: 'needs-input', promptId }
  }
  if (event.type !== 'completion' || event.completion.outcome !== 'success') {
    return null
  }
  const { sessionId, turnId, awaitingUser } = event.completion
  return {
    sessionId,
    stopKey: `turn:${turnId}`,
    turnId,
    reason: awaitingUser ? 'needs-input' : 'finished',
    ...(awaitingUser ? { awaitsReply: true } : {})
  }
}
