import type { AgentSessionClosedChat } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionConversationNames } from '#shared/agent-session/conversation-naming/agent-session-conversation-names'
import type { AgentSessionStatusSnapshot } from '#shared/agent-session/view/agent-session-status-snapshot-fold'
import type { StructuredAgentSessionListedChats } from './structured-agent-session-closed-chat-index'
import type { StructuredAgentSessionStatusChange } from './structured-agent-session-status-dispatch'

export type StructuredAgentSessionStatusFeedOwner = {
  activate: () => () => void
  /** Follows without insisting: a host that has no Native Chat yet is asked once, not retried. */
  followPassively: () => () => void
  /** Settles on the host's first status snapshot or refusal. */
  whenAnswered: () => Promise<void>
  /** Stable until that workspace's list changes. */
  getClosedChats: (workspaceId: string) => readonly AgentSessionClosedChat[]
  subscribeClosedChats: (workspaceId: string, listener: () => void) => () => void
  /** Every closed or Done chat the host lists; null until its first list. */
  getListedChats: () => StructuredAgentSessionListedChats | null
  subscribeListedChats: (listener: () => void) => () => void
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
