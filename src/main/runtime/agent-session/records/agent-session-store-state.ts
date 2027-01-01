import { decodePersistedAgentSessionRecord } from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { readSavedMove } from './agent-session-move'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOperationRow } from '#shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  isPersistedAgentSessionRecord,
  isPersistedAgentSessionObservationRecord,
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation,
  type AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionOrcaStopCause } from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import type { AgentSessionTabTable } from './agent-session-tab-table'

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

// A pending move can restore this workspace's chat, but has no process to stop.
export function workspaceChatStatus(
  state: AgentSessionStoreState,
  id: string,
  operation: 'sleep' | 'retain'
) {
  const row = state.unreadableRecords.get(id)
  if (!row) {
    return 'present'
  }
  const move = readSavedMove(id, row.raw)?.move
  return move && (move.state === 'moved' || operation === 'sleep') ? 'absent' : 'unreadable'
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
    hasUnreadable: inWorkspace.some(
      ({ sessionId }) => workspaceChatStatus(state, sessionId, 'retain') === 'unreadable'
    )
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
  const saved = readSavedMove(id, state.unreadableRecords.get(id)?.raw)
  if (saved) {
    throw agentSessionRefusalError(
      'execution_owner_reconciling',
      { reason: 'recordUnreadable' },
      `Continues on ${saved.move.label}`
    )
  }
  throw selected.kind === 'unreadable'
    ? agentSessionRefusalError('execution_owner_reconciling', { reason: 'recordUnreadable' })
    : agentSessionRefusalError('agent_session_identity_required', { reason: 'recordMissing' })
}

function unreadableRecordReason(value: unknown): string {
  if (isPersistedAgentSessionRecord(value)) {
    return 'record_key_session_id_mismatch'
  }
  const schemaVersion =
    typeof value === 'object' && value !== null && 'schemaVersion' in value
      ? value.schemaVersion
      : undefined
  return schemaVersion === AGENT_SESSION_RECORD_SCHEMA_VERSION
    ? 'current_shape_invalid'
    : 'unsupported_schema'
}

export function setUnreadableRecord(
  state: AgentSessionStoreState,
  sessionId: string,
  value: unknown,
  pastConversations?: AgentSessionRecord['pastConversations']
) {
  const decoded =
    isPersistedAgentSessionObservationRecord(value) && value.sessionId === sessionId
      ? decodePersistedAgentSessionRecord(structuredClone(value)).record
      : undefined
  const conversation = decoded
    ? agentSessionConversationView({
        ...decoded,
        ...(pastConversations && { pastConversations }),
        lease: { ...decoded.lease, unreconciled: true }
      })
    : undefined
  const move = decoded && readSavedMove(sessionId, value)?.move
  if (conversation && move) {
    Object.assign(conversation, {
      chatMove: Object.freeze({
        state: move.state,
        label: move.label,
        workspaceId: conversation.location.workspaceId,
        installationId: move.targetInstallationId,
        sessionId: move.targetSessionId,
        ...(move.botMove ? { withBot: true as const } : {})
      })
    })
  }
  state.unreadableRecords.set(sessionId, {
    reason: unreadableRecordReason(value),
    raw: value,
    ...(conversation ? { conversation: Object.freeze(conversation) } : {})
  })
}
