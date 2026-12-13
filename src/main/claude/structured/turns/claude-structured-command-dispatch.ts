import { randomUUID } from 'node:crypto'
import { agentSessionCompactCommandText } from '../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionCommandRun
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { dispatchClaudeTurn } from '../dispatch/claude-structured-dispatch'
import type { ClaudeSession } from '../claude-structured-session-state'

/** Open the command turn before sending; its result settles the waiter and closes that turn. */
export async function dispatchClaudeCommand(
  session: ClaudeSession,
  command: StructuredAgentSessionCommandRun,
  logger?: StructuredAgentSessionLogger
): Promise<AgentSessionCommandAdmission> {
  const sentUuid = randomUUID()
  session.translator?.beginCommand({
    ...command,
    providerSessionId: session.providerSessionId,
    sentUuid
  })
  try {
    const admission = await dispatchClaudeTurn(
      session,
      {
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
      },
      undefined,
      { ...(logger ? { logger } : {}), replaceOnUnwritten: false }
    )
    if (admission.state === 'rejected') {
      session.translator?.forgetCommand(command.turnId)
    }
    return admission
  } catch (error) {
    session.translator?.forgetCommand(command.turnId)
    throw error
  }
}
