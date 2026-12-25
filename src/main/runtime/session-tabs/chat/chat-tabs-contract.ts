import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import type { StructuredAgentSessionLaunchContinuationOnce } from '../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import type { TeammateHomeBots } from '../../agent-session/records/agent-session-record-home-names'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { WorkerRecovery } from '../../orchestration/workers/worker-recovery-contract'
import type { Late } from '../../parts/late'
import type { MobileChatForkCreation } from '../../terminal/launch/mobile-terminal-chat-fork-create'
import type { MobileTerminals } from '../../terminal/launch/mobile-terminals-contract'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { PersonChatTabs } from '../person/person-chat-tabs'
import type { SessionTabLists } from '../publication/session-tab-lists-contract'
import type { SessionTabEdits } from '../session-tab-edits-contract'
import type { StructuredChatHost } from './structured-chat-host-contract'
import type { StructuredSessionStartup } from './structured-session-startup'

/** The tabs that show structured chats, and restoring them. */
export type ChatTabs = {
  readonly personChatTabs: PersonChatTabs
  /** Settles once this start has continued (or offered) what the last run cut off. */
  readonly structuredAgentSessionLaunchContinuation: StructuredAgentSessionLaunchContinuationOnce
  /** The bots every record-store open of this runtime titles teammates' Homes by. */
  readonly teammateHomeBots: TeammateHomeBots
  readonly structuredSessionStartup: StructuredSessionStartup
  readonly mobileChatForks: MobileChatForkCreation

  chatTabPerson(sessionId: string): TabPerson
  teammateListsChat(sessionId: string, workspaceId: string): boolean
  prepareStructuredAgentSessionStartupRestoration(): Promise<void>
  projectVisibleStructuredAgentSessionTabs(sessionIds: Iterable<string>): void
  refreshStructuredConversationTabTitle(
    workspaceId: string,
    sessions: string | ReadonlySet<string>
  ): void
}

export type ChatTabsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  agents: PaneAgents
  tabs: SessionTabLists
  tabEdits: SessionTabEdits
  chatHost: StructuredChatHost

  launches: Late<TerminalLaunches, 'getTerminalLaunchResult' | 'resolveAgentLaunchRuntime'>
  mobileTerminals: Late<MobileTerminals, 'createRuntimeOwnedMobileSessionTerminal'>
  commands: Late<
    RuntimeCommands,
    'aiVault' | 'automations' | 'resolveRuntimeFileTarget' | 'runtimeFileTargets'
  >
  recovery: Late<WorkerRecovery, 'continueAfterStartupRestoration'>
}

/** What the runtime service offers its callers from here. */
export const CHAT_TABS_API = [
  'assertStructuredAdoptionTerminalWritersExited',
  'beginStructuredAgentSessionStartupOpen',
  'captureStructuredAgentSessionPresentation',
  'chatTabPeople',
  'chatTabPerson',
  'chatTabPersonOf',
  'currentLocalStructuredSessionPresentation',
  'focusLaunchedChatInHostWindow',
  'hasPublishedStructuredAgentSessionTab',
  'holdChatTabPlace',
  'isActiveStructuredAgentSessionTab',
  'listChatSessionTabs',
  'mayRunInAnotherTerminal',
  'modelCatalogWorkspaceFolder',
  'prepareStructuredAgentSessionRevealWorkspace',
  'prepareStructuredAgentSessionStartupRestoration',
  'projectStructuredAgentSessionTab',
  'projectVisibleStructuredAgentSessionTabs',
  'publishStructuredAgentSessionTab',
  'refreshStructuredConversationTabTitle',
  'removeCapturedStructuredSessionSavedTabs',
  'resolveLocalStructuredSessionSnapshotDestination',
  'resolveLocalStructuredSessionSnapshotWorktreeId',
  'restoreStructuredAgentSessionTabs',
  'retireStructuredAgentSessionTabFromSnapshot',
  'structuredAgentSessionLaunchContinuation',
  'subscribeStructuredAgentAvailability',
  'teammateChatList',
  'teammateChatTabSessionIds',
  'teammateListsChat',
  'workspaceChatRecords'
] as const
