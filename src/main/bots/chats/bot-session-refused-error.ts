import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  agentSessionStartRefusalParts,
  agentSessionWriteNoticeEnglish
} from '#shared/agent-session/failures/agent-session-refusal-notice'
import {
  agentSessionRefusalReference,
  type AgentSessionRefusalReference,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionRefusalFailure } from '#shared/agent-session/failures/agent-session-write-failure'

/** A chat a bot or a custom ACP agent launch could not open: people read the sentence, clients word the refusal in `data`. */
export class BotSessionRefusedError extends Error {
  readonly data: { refusal: AgentSessionRefusalReference }

  constructor(agent: string, refusal: AgentSessionWireRefusal) {
    super(
      agentSessionWriteNoticeEnglish(
        agentSessionStartRefusalParts(agentSessionRefusalFailure(refusal), {
          agentName: formatAgentTypeLabel(agent)
        })
      )
    )
    this.name = 'BotSessionRefusedError'
    this.data = { refusal: agentSessionRefusalReference(refusal) }
  }
}
