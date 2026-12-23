import type { AgentSessionConversationNames } from '../../../../../shared/agent-session/conversation-naming/agent-session-conversation-names'
import type { AgentSessionStatusSnapshot } from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import type { StructuredAgentSessionStatusChange } from './structured-agent-session-status-dispatch'

export type StructuredAgentSessionStatusFeedOwner = {
  activate: () => () => void
  /** The live map, updated in place: read entries, never use its identity as a change signal. */
  getSnapshot: () => AgentSessionStatusSnapshot
  /** Updated in place alongside `getNamingRevision`; read entries, compare `getNamingRevision` for changes. */
  getNamingSnapshot: () => AgentSessionConversationNames
  getNamingRevision: () => number
  getAssociationRevision: () => number
  getSessionSleepState: (sessionId: string) => number | null | undefined
  getNamingActive: (sessionId: string) => boolean | null
  getSessionObservation: (sessionId: string) => 'live' | 'unverifiable'
  /** Host-wide readers; each update says which sessions it touched. */
  subscribe: (listener: (change: StructuredAgentSessionStatusChange) => void) => () => void
  /** Per-chat readers wake only for updates touching their session. */
  subscribeSession: (sessionId: string, listener: () => void) => () => void
}
