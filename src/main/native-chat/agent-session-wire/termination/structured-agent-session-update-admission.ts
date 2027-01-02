import { BOT_IS_MOVING } from '#shared/bots/move/bot-move'
import {
  AgentSessionRefusalError,
  agentSessionRefusalError,
  refuseUnclassified
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { getOrcadStopTerminalAdmission } from '../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE } from '../../../runtime/terminal/stop/terminal-update-admission'
import { quitKeepsStructuredAgent } from './structured-agent-session-quit-keeps-agent'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'

type SendHost = { sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> }

// Check at journal admission so an update cannot accept a message and then refuse its agent.
export function updateAllowsSend(
  context: SendHost,
  sessionId: string,
  switchesAgent: boolean
): boolean {
  const admission = getOrcadStopTerminalAdmission()
  if (!admission?.isClosed()) {
    return true
  }
  const child = context.sessions.get(sessionId)?.child
  return (
    !switchesAgent &&
    child?.phase === 'ready' &&
    !child.close &&
    (!admission.pausesAttachedChatSends() || quitKeepsStructuredAgent(sessionId, child))
  )
}

type PausableHost = { deps: Pick<StructuredAgentSessionHostDeps, 'chatPaused'> }
type ReplyOnlyHost = { deps: Pick<StructuredAgentSessionHostDeps, 'chatReplyOnly'> }

export function assertChatNotPaused(
  context: PausableHost,
  sessionId: string,
  founding?: AgentSessionConversationView
): void {
  const paused = context.deps.chatPaused?.(sessionId, founding)
  if (paused === 'leaving') {
    throw new AgentSessionRefusalError(
      refuseUnclassified('execution_owner_reconciling', BOT_IS_MOVING)
    )
  }
  if (paused) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'botPaused' },
      'This bot is paused.'
    )
  }
}

/** A reply-only background run takes only its opening prompt; refuse later sends and commands. */
export function assertChatNotReplyOnly(context: ReplyOnlyHost, sessionId: string): void {
  if (context.deps.chatReplyOnly?.(sessionId)) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'backgroundRunReadOnly' },
      'This background run is read-only.'
    )
  }
}

/** Every way a turn starts asks this: a paused bot's chat takes none, a reply-only run takes no follow-ups, and an update may hold them. */
export function assertChatTakesSend(
  context: SendHost & PausableHost & ReplyOnlyHost,
  sessionId: string,
  switchesAgent: boolean,
  founding?: AgentSessionConversationView
): void {
  assertChatNotPaused(context, sessionId, founding)
  if (!founding) {
    assertChatNotReplyOnly(context, sessionId)
  }
  if (!updateAllowsSend(context, sessionId, switchesAgent)) {
    throw new AgentSessionRefusalError(
      refuseUnclassified('execution_owner_reconciling', TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE)
    )
  }
}
