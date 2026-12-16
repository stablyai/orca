import {
  agentSessionFailureFact,
  type AgentSessionAttachmentProblem,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { ACP_MAX_LINE_BYTES } from '../transport/acp-peer-limits'

// Reserve space for the JSON-RPC envelope around the prompt blocks.
export const ACP_PROMPT_LINE_BUDGET = ACP_MAX_LINE_BYTES - 64 * 1024
// Budget raw images for base64's 4:3 expansion and leave room for text.
export const ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES =
  Math.floor((ACP_PROMPT_LINE_BUDGET * 3) / 4) - 1024 * 1024
// OpenCode 2 fails the turn for any image or linked file over 20 MiB.
export const ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024

/** A local dispatch refusal, distinct from an agent rejection. */
export class AcpPromptContentError extends Error {
  constructor(readonly failure: SubmissionRejectionFact) {
    super(`ACP prompt refused: ${failure.kind}`)
    this.name = 'AcpPromptContentError'
  }
}

export function attachmentProblem(
  attachment: AgentSessionAttachmentProblem
): AcpPromptContentError {
  return new AcpPromptContentError(agentSessionFailureFact('attachmentInvalid', { attachment }))
}
