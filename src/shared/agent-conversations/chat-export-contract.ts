import type { AgentJournalCursor } from '../agent-session/journal/agent-session-journal-identity'

export type ChatExportSnapshot = { sessionId: string; head: AgentJournalCursor }

export type ChatExportRequest = {
  id: string
  snapshot?: ChatExportSnapshot
  before?: AgentJournalCursor
  checkOnly?: boolean
}

export type ChatExportMetadata = {
  orcaSessionId: string
  sessionId: string
  title: string | null
  agent: string
  bot: string | null
  createdAt: number
}

export type ChatExportBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string }
  | { kind: 'image' }

export type ChatExportEntry = {
  itemId: string
  observedAt: number
} & (
  | { kind: 'message'; role: 'user' | 'assistant'; blocks: ChatExportBlock[] }
  | { kind: 'tool'; name: string }
  | { kind: 'clear' }
)

export type ChatExportPage = {
  metadata: ChatExportMetadata
  snapshot: ChatExportSnapshot
  entries: ChatExportEntry[]
  nextCursor: AgentJournalCursor | null
}
