import type { VibeForkMapping } from '../../agent-session-journal/forks/vibe-fork-mapping'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AiVaultConversationCopy } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { NativeCopyCoverage } from '../../agent-session-journal/context-epochs/journal-history-origin'

export type CopyStructuredAgentSessionConversation = (
  input: StructuredAgentSessionConversationCopyInput
) => Promise<StructuredConversationCopyResult>

export type StructuredConversationCopyResult = AiVaultConversationCopy & {
  resumeCursor?: string
  coverage?: NativeCopyCoverage
  vibeMapping?: VibeForkMapping
  /** The source's live scheduled tasks were left out of the copy. */
  sourceKeepsSchedules?: true
}

export type StructuredAgentSessionConversationCopyInput = {
  record?: AgentSessionRecord
  checkpoint?: {
    selectedItemId: string
    settled: boolean
    beforeMessage?: { sessionId: string; uuid: string }
    throughMessage?: { sessionId: string; uuid: string }
    rootMessage?: { sessionId: string; uuid: string }
    turnId?: string
  }
  title?: string
  signal?: AbortSignal
  identity: AgentSessionJournalIdentity
  /** Destination chat session ID when forking into a new Orca chat; absent for CLI copies. */
  targetSessionId?: string
  providerSessionId: string
  accountHome: AgentSessionAccountHome
}
