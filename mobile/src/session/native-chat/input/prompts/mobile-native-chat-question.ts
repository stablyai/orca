import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'

export type MobileChatQuestion = {
  question: string
  /** Structured prompt identity, present only for durable host prompts. */
  prompt?: { itemId: string; expectedRevision: number }
  /** The journal item's producing subagent; null for the session's own agent, absent when unknown. */
  subagentId?: string | null
  /** Its questions, answered on the stepped ask card; a lone question is a group of one. */
  questions: readonly AgentJournalQuestion[]
  /** Where a chat keeps this prompt's unsent answer. */
  draftKey?: string
}

export function mobileChatQuestionKey(question: MobileChatQuestion): string {
  return JSON.stringify(question)
}
