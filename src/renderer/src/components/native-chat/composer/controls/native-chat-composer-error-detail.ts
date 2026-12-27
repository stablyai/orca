import type { StructuredAgentSessionCommandRefusalCause } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'

export type NativeChatComposerErrorDetail = {
  /** Error text Orca did not write, shown apart and copyable. */
  errorText?: string
  /** A refused send or command's cause: its line is said only while that still holds. */
  refusedWhile?: StructuredAgentSessionCommandRefusalCause | 'mentionHold'
}
