import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { readSessionParties } from '../../orchestration/addressing/session-party-reader'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { structuredSessionMailReach } from '../../orchestration/mailbox/routing/structured-session-mail-address'
import {
  clearedInto,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { observeStructuredSession } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerHostScope } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { ReferenceAgentCandidate } from './runtime-reference-find'

type OpenChat = { record: AgentSessionConversationView; local: boolean }

/** Adds the agent of every open chat and returns the panes those chats occupy. */
export function appendChatAgents(
  append: (workspaceId: string, candidate: ReferenceAgentCandidate) => void,
  {
    sessions,
    canonicalStore,
    db,
    includesWorkspace
  }: {
    sessions: AgentSessionRecordReader | null
    /** The running host's own store; `sessions` may be another reader. */
    canonicalStore: AgentSessionRecordReader | null
    db: OrchestrationDb | null
    includesWorkspace: (hostId: ExecutionHostId, workspaceId: string) => boolean
  }
): ReadonlySet<string> {
  const chats = listOpenChats(sessions, includesWorkspace)
  const rootOf = createCanonicalOrcaSessionResolver(canonicalStore)
  const parties =
    db &&
    readSessionParties(
      db,
      chats.flatMap(({ record, local }) =>
        local && isOrcaSessionId(record.sessionId) ? [rootOf(record.sessionId)] : []
      )
    )
  const chatPanes = new Set<string>()
  for (const { record, local } of chats) {
    const paneKey = chatPaneKey(record.sessionId)
    chatPanes.add(
      paneIdentity(record.location.executionHostId, record.location.workspaceId, paneKey)
    )
    const reachable =
      local && sessions
        ? structuredSessionMailReach(sessions, record, parties, canonicalStore).kind === 'reachable'
        : false
    append(record.location.workspaceId, {
      hostId: record.location.executionHostId,
      agent: record.provider,
      paneKey,
      sessionId: record.sessionId,
      sessionIds: [
        record.sessionId,
        ...record.providerHandleChain.map(({ handle }) => handle.nativeId)
      ],
      liveness: local ? observeStructuredSession(record.sessionId).status : 'unverifiable',
      ...(reachable && isOrcaSessionId(record.sessionId)
        ? { mailbox: formatOrcaSessionAddress(record.sessionId) }
        : {})
    })
  }
  return chatPanes
}

export function paneIdentity(
  hostId: ExecutionHostId,
  workspaceId: string,
  paneKey: string
): string {
  return JSON.stringify([hostId, workspaceId, paneKey])
}

function listOpenChats(
  sessions: AgentSessionRecordReader | null,
  includesWorkspace: (hostId: ExecutionHostId, workspaceId: string) => boolean
): OpenChat[] {
  const visible = sessions?.getVisibleSessionTabIndex?.()
  const visibleIds = visible?.present ? new Set(visible.sessionIds) : null
  const chats: OpenChat[] = []
  for (const record of sessions?.listRecords() ?? []) {
    if (
      clearedInto(record) ||
      // Closed chat records outlive tabs and must not surface as workspace agents.
      (visibleIds && !visibleIds.has(record.sessionId)) ||
      !includesWorkspace(record.location.executionHostId, record.location.workspaceId)
    ) {
      continue
    }
    chats.push({ record, local: structuredWorkerHostScope(record.location) !== null })
  }
  return chats
}
