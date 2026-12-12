import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

/** A message a session took, as its host admitted it. */
export type AdmittedMessage = {
  sessionId: string
  workspaceId: string
  /** The send's id; its journal item is `agentJournalSubmissionKey(clientMessageId)`. */
  clientMessageId: string
  body: AgentJournalMessageItem
  /** Sent into the running turn rather than opening one. */
  joinsRunningTurn: boolean
}
