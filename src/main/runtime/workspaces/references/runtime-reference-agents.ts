import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { peekOpenedAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-slot'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  conversationRecordReader,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { appendChatAgents } from './reference-chat-agents'
import { appendTerminalAgents, type ReferenceAgentSource } from './reference-terminal-agents'
import type { ReferenceAgentCandidate, ReferenceAgentIndex } from './runtime-reference-find'

export function referenceConnectionHosts(
  repos: readonly Repo[]
): Map<string, ExecutionHostId | null> {
  const hosts = new Map<string, ExecutionHostId | null>()
  for (const repo of repos) {
    if (!repo.connectionId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    const previous = hosts.get(repo.connectionId)
    hosts.set(repo.connectionId, previous === undefined || previous === hostId ? hostId : null)
  }
  return hosts
}

/** The agents of each workspace: its open chats first, then the agents its terminals report. */
export function createReferenceAgentIndex(
  runtime: ReferenceAgentSource,
  db: OrchestrationDb | null,
  sessionReader?: AgentSessionRecordReader | null,
  workspaceKeys?: ReadonlySet<string>,
  connectionHosts?: ReadonlyMap<string, ExecutionHostId | null>
): ReferenceAgentIndex {
  const canonicalStore = readAgentSessionRecordStore()
  const sessions =
    sessionReader === undefined ? (canonicalStore ?? coldConversationReader()) : sessionReader
  const index = new Map<string, ReferenceAgentCandidate[]>()
  const append = (workspaceId: string, candidate: ReferenceAgentCandidate): void => {
    const key = composeWorktreeHostIdentity(candidate.hostId, workspaceId)
    const entries = index.get(key) ?? []
    entries.push(candidate)
    index.set(key, entries)
  }
  const includesWorkspace = (hostId: ExecutionHostId, workspaceId: string): boolean =>
    !workspaceKeys || workspaceKeys.has(composeWorktreeHostIdentity(hostId, workspaceId))
  const chatPanes = appendChatAgents(append, { sessions, canonicalStore, db, includesWorkspace })
  appendTerminalAgents(append, { runtime, chatPanes, connectionHosts, includesWorkspace })
  return index
}

function coldConversationReader(): AgentSessionRecordReader | null {
  const store = peekOpenedAgentSessionRecordStore()
  return store ? conversationRecordReader(store) : null
}
