import {
  AgentSessionRefusalError,
  refuse,
  type AgentSessionWireRefusalCode
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRefusalDetailsByCode } from '#shared/agent-session/failures/agent-session-refusal-details'

/** Only copy errors authored here may pass through the host's generic provider failure. */
export class AgentConversationCopyError extends Error {}

export class AgentConversationCopyStartError extends AgentConversationCopyError {}

/** Clean cancellation requested by the user or host shutdown before commit. */
export class AgentConversationCopyCancelledError extends Error {
  constructor(message = 'Conversation copy cancelled.') {
    super(message)
    this.name = 'AbortError'
  }
}

export function isConversationCopyCancelledError(error: unknown): boolean {
  return (
    error instanceof AgentConversationCopyCancelledError ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

/** Refused before anything was written, so the new chat cannot exist. */
export class AgentConversationNotCopiedError extends AgentConversationCopyError {
  constructor(
    message: string,
    readonly reason: 'savedConversationMissing' | 'turnActive'
  ) {
    super(message)
  }
}

/** This account home cannot supply the chat, and nothing was copied: another home may be tried. */
export class AgentConversationCopySourceMissingError extends AgentConversationCopyError {}

export function agentConversationCopyRefusal<C extends AgentSessionWireRefusalCode>(
  code: C,
  details: NoInfer<AgentSessionRefusalDetailsByCode[C]>,
  message: string
): AgentSessionRefusalError {
  return new AgentSessionRefusalError(refuse(code, details, message), {
    cause: new AgentConversationCopyError(message)
  })
}
