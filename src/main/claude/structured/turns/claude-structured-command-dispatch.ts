import { randomUUID } from 'node:crypto'
import { agentSessionCompactCommandText } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '#shared/agent-session/failures/agent-session-failure'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionAdapter
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isAgentSessionOptionRejectedError } from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { dispatchClaudeTurn } from '../dispatch/claude-structured-dispatch'
import { claudeDispatchRejection } from '../dispatch/claude-structured-dispatch-content'
import { applyClaudeModelOptions } from '../launch/claude-structured-message-options'
import type { ClaudeSession } from '../claude-structured-session-state'

/** Open the command turn before sending; its result settles the waiter and closes that turn. */
export async function dispatchClaudeCommand(
  session: ClaudeSession,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['compact']>>[0],
  timeoutMs: number | undefined
): Promise<AgentSessionCommandAdmission> {
  const { command } = input
  const { model, effort } = input.executionOptions ?? {}
  // Claude compacts on the choices it has; picks made since the last message aren't there yet.
  if (model !== undefined || effort !== undefined) {
    try {
      await applyClaudeModelOptions(session, { model, effort }, timeoutMs)
    } catch (error) {
      const refusal = isAgentSessionOptionRejectedError(error) ? error.rejection : undefined
      return {
        state: 'rejected',
        ...claudeDispatchRejection(
          refusal ??
            agentSessionFailureFact('providerRejected', { detail: providerDiagnosticOf(error) })
        )
      }
    }
  }
  const sentUuid = randomUUID()
  session.translator?.beginCommand({
    ...command,
    providerSessionId: session.providerSessionId,
    sentUuid
  })
  try {
    const admission = await dispatchClaudeTurn(session, {
      clientMessageId: command.clientMessageId,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: agentSessionCompactCommandText(command.instructions) }]
      },
      ...(command.running.requestedAt === undefined
        ? {}
        : { requestedAt: command.running.requestedAt }),
      sentUuid
    })
    if (admission.state === 'rejected') {
      session.translator?.forgetCommand(command.turnId)
    }
    return admission
  } catch (error) {
    session.translator?.forgetCommand(command.turnId)
    throw error
  }
}
