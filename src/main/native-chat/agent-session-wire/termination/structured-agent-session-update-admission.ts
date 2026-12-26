import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { getOrcadStopTerminalAdmission } from '../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE } from '../../../runtime/terminal/stop/terminal-update-admission'
import { quitKeepsStructuredAgent } from './structured-agent-session-quit-keeps-agent'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'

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

export function assertUpdateAllowsSend(
  context: SendHost,
  sessionId: string,
  switchesAgent: boolean
): void {
  if (!updateAllowsSend(context, sessionId, switchesAgent)) {
    throw new AgentSessionRefusalError(
      refuseUnclassified('execution_owner_reconciling', TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE)
    )
  }
}
