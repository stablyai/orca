import type { AgentJournalCursor } from '../agent-session/journal/agent-session-journal-identity'

export type DesktopChatRequest = {
  environmentId: string
  pairingRevision: number
  sessionId?: string
  limit: number
}

export type DesktopChatMessage = {
  role: 'user' | 'assistant'
  text: string
  observedAt: number | null
  incomplete?: true
  shortened?: true
}

export type DesktopChatRow = {
  orcaSessionId: string
  worktreeId: string
  agent: string | null
  readable: boolean
  cursor: AgentJournalCursor | null
  entries?: DesktopChatMessage[]
}

export type DesktopChatSnapshot = {
  source: 'desktop-cache'
  environmentId: string
  stale: true
  limited: true
  agents: DesktopChatRow[]
}

export type DesktopChatReply = { requestId: string; agents: DesktopChatRow[] }
