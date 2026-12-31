import type { ActivityMarks } from '#shared/agent-status/activity-marks/activity-mark-patch'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalToolCompletion } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import type { NotificationAttentionAcknowledgement } from '#shared/notifications/notification-settings-types'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeBots } from '../agent-session/runtime-bots-contract'
import type { AgentListVerdictMirror } from '../client/agent-list-verdict-mirror'
import type { RuntimeClientEventBus } from '../client/events/runtime-client-event-bus'
import type { WorktreeRowsChanges } from '../client/events/worktree-rows-change-events'
import type { RuntimeSubscriptionRegistry } from '../client/runtime-subscription-registry'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { Late } from '../parts/late'
import type { RuntimeMobileNotificationController } from '../push/notifications/runtime-mobile-notification-controller'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import type { TerminalOutput } from '../terminal/output/terminal-output-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceChangeNotices } from '../workspaces/catalog/workspace-change-notices'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeWorktreeLifecycleEvents } from '../workspaces/lifecycle/runtime-worktree-lifecycle-events'
import type { RuntimeWorktreeLifecycleEvent } from '../workspaces/lifecycle/worktree-lifecycle-event'
import type { RuntimeWorkspaceNavigation } from '../workspaces/startup/runtime-workspace-navigation'
import type { StructuredPromptSettlements } from './structured-prompt-settlements'

/** The client event bus and the change notices sent on it. */
export type RuntimeEvents = {
  onChatToolCompletions?: (
    chat: AgentSessionJournalIdentity,
    epoch: string,
    tools: readonly JournalToolCompletion[]
  ) => void
  readonly clientEvents: RuntimeClientEventBus
  readonly worktreeLifecycleEvents: RuntimeWorktreeLifecycleEvents<RuntimeWorktreeLifecycleEvent>
  readonly mobileNotifications: RuntimeMobileNotificationController
  readonly promptSettlements: StructuredPromptSettlements
  readonly emitClientEvent: (event: RuntimeClientEvent) => void
  /** The live desktop window's Agents-list verdicts; null with no window, so worktree.ps falls back to host marks. */
  readonly agentList: AgentListVerdictMirror
  readonly workspaceChanges: WorkspaceChangeNotices
  readonly workspaceNavigation: RuntimeWorkspaceNavigation
  readonly worktreeRowsChanges: WorktreeRowsChanges | null
  readonly subscriptions: RuntimeSubscriptionRegistry

  countTerminalSideEffectConsumingClientEventListeners(): number
  wireActivityMarkChanges(): void
  /** The host's activity marks while no window owns verdicts (not even withheld during reload); null otherwise. */
  readWindowlessMarks(): ActivityMarks | null
  notifyWorktreesChanged: WorkspaceChangeNotices['notifyWorktreesChanged']
  notifyReposChanged(): void
  publishWorkspaceMetadataSet: WorkspaceChangeNotices['publishWorkspaceMetadataSet']
  notifyBranchRenamed(repoId: string): void
  notifyFolderWorkspaceChanged(): void
  onWorktreeLifecycle(listener: (event: RuntimeWorktreeLifecycleEvent) => void): () => void
  emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void
  /** This host's MCP server list changed; its windows and every other client re-read it. */
  notifyMcpServersChanged(meta?: { displayOnly?: boolean }): void
  /** What this host keeps of its threads changed; its windows and paired desktops read them again. */
  notifyThreadsChanged(): void
  /** An owner's read retires phone alerts and tells every client; a teammate's does nothing (rule 6). */
  acknowledgeOwnerAttention(
    acknowledgement: NotificationAttentionAcknowledgement,
    reader: RpcCallerScope | undefined
  ): void
}

export type RuntimeEventsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  catalog: WorkspaceLookups

  output: Late<TerminalOutput, 'makeDecorativeTitleGateKey' | 'terminalSideEffects'>
  bots: Late<
    RuntimeBots,
    'agentListChangedBotIds' | 'botChangeNotices' | 'notifyProjectBoundBotMcpScopesChanged'
  >
}
