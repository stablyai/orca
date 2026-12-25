import { acpCommandName } from '../../../shared/agent-session/requests/acp-command-text'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpSteerMode } from './acp-turn-dispatch-contract'

/** How a chat message, not mail, reaches an agent whose prompt is running. */
export function acpSteerMode(
  { options }: Pick<AcpStructuredSession, 'options'>,
  body: AgentJournalMessageItem
): AcpSteerMode {
  if (body.from !== undefined) {
    return 'cancel'
  }
  if (options.dialect.sessionSteering?.injectsCommandsAsText) {
    // An attached image does not stop the agent from reading the command.
    const text = body.blocks.find((block) => block.type === 'text')
    const name = text && acpCommandName({ ...body, blocks: [text] })
    if (name && options.readCommands()?.some((command) => command.name === name)) {
      return 'wait'
    }
  }
  return 'steer'
}
