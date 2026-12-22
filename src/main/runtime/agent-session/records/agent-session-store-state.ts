import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOperationRow } from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionOrcaStopCause } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import type { AgentSessionTabTable } from './agent-session-tab-table'
import { decodePersistedAgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isProviderHandoffBoundaryIntact } from './agent-session-record-provider-switch'

export type RetiredAgentSessionClaimKey = { keyId: string; retiredAt: number }

export type AgentSessionStoreState = {
  records: Map<string, AgentSessionRecord>
  operations: Map<string, AgentSessionOperationRow>
  retiredClaimKeys: RetiredAgentSessionClaimKey[]
  /** Rows this build cannot validate, kept with a durable refusal reason. */
  unreadableRecords: Map<
    string,
    { reason: string; raw: unknown; conversation?: AgentSessionConversationView }
  >
  /** Chat tab id → the conversation it shows; null until this store first records a tab. */
  sessionTabs: AgentSessionTabTable | null
  /** Prior runtime endings, read at load; missing/null evidence attributes no death to Orca. */
  runtimeEnds?: ReadonlyMap<string, AgentSessionOrcaStopCause> | null
}

export type LoadedAgentSessionStoreState = AgentSessionStoreState & {
  clearPredecessors: Map<string, Set<string>>
  localFolderWorkspaceIds?: Set<string>
  ownedRows?: StoredOwnedConversationRow[]
}

/** A displaced provider conversation and the chat that owns it, shared by the SQLite writer and the host index. */
export type StoredOwnedConversationRow = {
  provider: string
  nativeId: string
  sessionId: string
  /** The chat no longer shows this conversation (/clear or a portable rewind), so it lists on its own. */
  hiddenFromChat?: true
}

export const ownedConversationKey = (provider: string, nativeId: string): string =>
  `${provider}\0${nativeId}`

/** Still-valid previousHandleChain identities from an already loaded reversible handoff. */
export function intactHandoffOwnedRows(record: AgentSessionRecord): StoredOwnedConversationRow[] {
  const handoff = record.providerHandoff
  const chain =
    handoff?.previousHandleChain && isProviderHandoffBoundaryIntact(record)
      ? decodePersistedAgentSessionProviderHandleChain(handoff.previousHandleChain)
      : null
  return (chain ?? []).map(({ handle }) => ({
    provider: handle.agent,
    nativeId: handle.nativeId,
    sessionId: record.sessionId
  }))
}

// Store commits replace rows, so their views can be shared for the lifetime of each row.
const conversationViews = new WeakMap<AgentSessionRecord, AgentSessionConversationView>()

function conversationViewFor(record: AgentSessionRecord): AgentSessionConversationView {
  let view = conversationViews.get(record)
  if (view === undefined) {
    view = agentSessionConversationView(record)
    conversationViews.set(record, view)
  }
  return view
}

export function heldAgentSessionIds(state: AgentSessionStoreState): string[] {
  return [...state.records.keys(), ...state.unreadableRecords.keys()]
}

export function getAgentSessionConversation(
  state: AgentSessionStoreState,
  id: string
): AgentSessionConversationView | null {
  const record = state.records.get(id)
  return record
    ? conversationViewFor(record)
    : (state.unreadableRecords.get(id)?.conversation ?? null)
}

export function hasAgentSessionConversation(state: AgentSessionStoreState, id: string): boolean {
  return state.records.has(id) || !!state.unreadableRecords.get(id)?.conversation
}

export function listAgentSessionConversations(
  state: AgentSessionStoreState
): AgentSessionConversationView[] {
  return projectAgentSessionConversations(state, conversationViewFor)
}

export function listUncachedAgentSessionConversations(
  state: AgentSessionStoreState
): AgentSessionConversationView[] {
  return projectAgentSessionConversations(state, agentSessionConversationView)
}

function projectAgentSessionConversations(
  state: AgentSessionStoreState,
  project: (record: AgentSessionRecord) => AgentSessionConversationView
): AgentSessionConversationView[] {
  return [...state.records.values()]
    .map(project)
    .concat(
      [...state.unreadableRecords.values()].flatMap((row) =>
        row.conversation ? [row.conversation] : []
      )
    )
}

/** Readable chats of exactly this workspace, and whether one this build cannot validate is also there. */
export function listAgentSessionWorkspaceSessions(
  state: AgentSessionStoreState,
  scoped: readonly AgentSessionConversationView[],
  location: AgentSessionExecutionLocation
): { sessionIds: string[]; hasUnreadable: boolean } {
  const inWorkspace = scoped.filter((conversation) =>
    agentSessionExecutionLocationsEqual(conversation.location, location)
  )
  return {
    sessionIds: inWorkspace.flatMap(({ sessionId }) =>
      state.records.has(sessionId) ? [sessionId] : []
    ),
    hasUnreadable: inWorkspace.some(({ sessionId }) => !state.records.has(sessionId))
  }
}

export function selectWritableAgentSessionRecord(state: AgentSessionStoreState, id: string) {
  const record = state.records.get(id)
  return record
    ? { kind: 'writable' as const, record }
    : { kind: state.unreadableRecords.has(id) ? ('unreadable' as const) : ('missing' as const) }
}

/** The shared authority boundary for any fresh effect, distinct from conversation presence. */
export function requireWritableAgentSessionRecord(
  state: AgentSessionStoreState,
  id: string
): AgentSessionRecord {
  const selected = selectWritableAgentSessionRecord(state, id)
  if (selected.kind === 'writable') {
    return selected.record
  }
  throw selected.kind === 'unreadable'
    ? agentSessionRefusalError('execution_owner_reconciling', { reason: 'recordUnreadable' })
    : agentSessionRefusalError('agent_session_identity_required', { reason: 'recordMissing' })
}
