import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentSessionArchiveResult,
  AgentSessionSidebarListResult,
  AgentSessionUnarchiveResult
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-sidebar-params'
import type {
  ThreadsChangeRequest,
  ThreadsSyncRequest
} from '#shared/rpc-contract/threads/threads-params'
import type { ThreadsSyncResult } from '#shared/threads/thread-sync-wire'
import type {
  ThreadsChangeResult,
  ThreadsListResult,
  ThreadState
} from '#shared/threads/thread-wire'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/rows/status-row-types'
import type { RuntimeBots } from '../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { AgentMail } from '../orchestration/mailbox/agent-mail-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { SessionTabClosing } from '../session-lifecycle/close/session-tab-closing-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeWorktreeAgentSource } from '../workspaces/process-listing/runtime-worktree-agent-source'

/** Which threads are done, snoozed or closed on this host, for every device that lists them. */
export type Threads = {
  /** Answers each open thread's state for one listing. */
  openStates(
    rowSources: ReadonlyMap<string, RuntimeWorktreeAgentSource>,
    orchestrationByPaneKey:
      | Readonly<Record<string, { parentPaneKey?: string | null }>>
      | null
      | undefined,
    worktrees: readonly Pick<ResolvedWorktree, 'id' | 'orchestrationProvenance'>[]
  ): (source: RuntimeWorktreeAgentSource) => ThreadState | undefined
  /** When the person last sent it a message, else when its turn or state began. */
  placedAt(source: RuntimeWorktreeAgentSource): number
  listClosed(revision?: string): Promise<ThreadsListResult>
  change(request: ThreadsChangeRequest): Promise<ThreadsChangeResult>
  listSidebarChats(params: {
    worktreeId?: string
    includeArchived?: boolean
  }): Promise<AgentSessionSidebarListResult>
  archiveSidebarChat(conv: AgentSessionConversationView): Promise<AgentSessionArchiveResult>
  unarchiveSidebarChat(conv: AgentSessionConversationView): Promise<AgentSessionUnarchiveResult>

  /** What this host keeps of every thread, after taking in what a desktop kept. */
  sync(request: ThreadsSyncRequest): ThreadsSyncResult

  /** What already waits on the person in a pane. */
  standingRequests(paneKey: string): readonly string[] | undefined
  /** The person chose something for the thread open in this pane. */
  keepLook(paneKey: string): void
  chatTabHidden(sessionId: string): void
  /** Marks the threads of deleted chats deleted: nothing can open them again. */
  dropDeletedChats(): void
  agentEnded(row: EnrichedAgentHookEventPayload): void
  /** The person opened or read these panes' threads. */
  noteRead(paneKeys: readonly string[]): void
  agentRowChanged(row: AgentStatusIpcPayload): void
  /** Starts following tab names and the saved records. */
  start(): void
}

export type ThreadsDeps = {
  host: Pick<RuntimeHost, 'store' | 'requireStore'> & {
    inputs: Pick<RuntimeHost['inputs'], 'retireUserClosedPaneResume'>
  }
  records: Pick<
    TerminalRecords,
    'hasLiveTerminalForPaneKey' | 'getTerminalHandleForPaneKey' | 'getPtyRecordForPaneKey'
  >
  catalog: Pick<
    WorkspaceLookups,
    'listResolvedWorktreeSnapshot' | 'visibleResolvedWorktreeSnapshot'
  >
  events: Pick<RuntimeEvents, 'emitClientEvent' | 'notifyThreadsChanged'> & {
    agentList: Pick<RuntimeEvents['agentList'], 'noteFallback'>
  }
  agents: Pick<
    PaneAgents,
    | 'readAgentStatusOfPanes'
    | 'readPaneAgentIdentity'
    | 'getAgentStatusOrchestrationContextForPaneKey'
  > & {
    paneAgentStatuses: Pick<PaneAgents['paneAgentStatuses'], 'list'>
    agentTransitions: Pick<PaneAgents['agentTransitions'], 'subscribeHostLists'>
  }
  bots: Pick<
    RuntimeBots,
    'agentOrchestrationByPaneKey' | 'agentListChangedBotIds' | 'botOfWorkspace'
  >
  mail: {
    orchestrationSenderNames: Pick<AgentMail['orchestrationSenderNames'], 'agentRowNamer'>
  }
  queries: Pick<TerminalQueries, 'inspectTerminalProcess'>
  tabClose: Pick<SessionTabClosing, 'closeTerminal' | 'closeMobileSessionTab'>
  ptyHost: Pick<PtyHost, 'ptyController'>
}
