import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '#shared/bot-types'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { RefusedPaneResume } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { chatTabPersonOf, sharedHomeAgent } from '../../../bots/team-share/chat-tab-person'
import {
  HOST_STATE_PERSON,
  type NewChatTabPerson,
  type TabPerson
} from '../../../bots/team-share/teammate-rules'
import { LazyStructuredAgentAvailability } from '../../agent-session/launch/lazy-structured-agent-availability'
import type { StructuredAgentAvailabilityReader } from '../../agent-session/launch/structured-agent-availability'
import { StructuredAgentSessionLaunchContinuationOnce } from '../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import type { TeammateHomeBots } from '../../agent-session/records/agent-session-record-home-names'
import {
  startLocalAgentSessionRecordStoreOpen,
  type AgentSessionRecordStoreStartupOpen
} from '../../agent-session/records/local-agent-session-record-store-startup-open'
import type { FocusEditorTabOptions } from '../../client/events/runtime-notifier-contract'
import type { ConversationInOtherTerminal } from '../../terminal/launch/conversation-in-other-terminal'
import type { MobileChatForkCreation } from '../../terminal/launch/mobile-terminal-chat-fork-create'
import type { PersonChatTabs } from '../person/person-chat-tabs'
import { resolveRuntimeLocalStructuredSessionSnapshotDestination } from '../restoration/mobile-session-structured-alias-merge'
import { createChatLaunchControls } from './chat-launch-controls'
import { focusOpenChatTab } from './open-chat-tab-focus'
import { createChatTabControls } from './chat-tab-controls'
import { holdChatTabPlace } from './chat-tab-place-hold'
import type { ChatTabPublisher } from './chat-tab-publisher'
import type { ChatTabs, ChatTabsDeps } from './chat-tabs-contract'
import type { LocalChatTabs } from './local-chat-tabs'
import type { ModelCatalogWorkspaceFolder } from './model-catalog-workspace-folder'
import { structuredConversationTabNamer } from './structured-conversation-tab-namer'
import { retitleConversationsAndForks } from './structured-conversation-tab-title'
import type { StructuredSessionStartup } from './structured-session-startup'
import {
  capturedStructuredSessionSavedTabChanges,
  captureStructuredSessionPresentation
} from './structured-session-tab-presentation'
import type { StructuredSessionRawPublicationInput } from './structured-session-tab-publication'
import { prepareStructuredWorkspaceAuthority } from './structured-workspace-authority'
import type { VisibleChatTabs } from './visible-chat-tabs'
import type { WorkspaceChatRecords } from './workspace-chat-records'

export class ChatTabsPart implements ChatTabs {
  readonly personChatTabs: PersonChatTabs
  readonly structuredSessionStartup: StructuredSessionStartup
  readonly structuredAgentSessionLaunchContinuation =
    new StructuredAgentSessionLaunchContinuationOnce()
  readonly workspaceChatRecords: WorkspaceChatRecords
  readonly modelCatalogWorkspaceFolder: ModelCatalogWorkspaceFolder
  readonly mobileChatForks: MobileChatForkCreation
  readonly teammateHomeBots: TeammateHomeBots = () => this.bots()

  private readonly localChatTabs: LocalChatTabs
  private readonly visibleChatTabs: VisibleChatTabs
  private readonly chatTabPublisher: ChatTabPublisher
  private readonly conversationInOtherTerminal: ConversationInOtherTerminal
  private readonly chatAvailability: LazyStructuredAgentAvailability

  constructor(private readonly deps: ChatTabsDeps) {
    const tabs = createChatTabControls(deps, {
      resolveLocalStructuredSessionSnapshotWorktreeId: (id) =>
        this.resolveLocalStructuredSessionSnapshotWorktreeId(id),
      resolveLocalStructuredSessionSnapshotDestination: (id) =>
        this.resolveLocalStructuredSessionSnapshotDestination(id)
    })
    this.personChatTabs = tabs.personChatTabs
    this.structuredSessionStartup = tabs.structuredSessionStartup
    this.workspaceChatRecords = tabs.workspaceChatRecords
    this.localChatTabs = tabs.localChatTabs
    this.visibleChatTabs = tabs.visibleChatTabs
    this.chatTabPublisher = tabs.chatTabPublisher

    const launches = createChatLaunchControls(deps)
    this.modelCatalogWorkspaceFolder = launches.modelCatalogWorkspaceFolder
    this.conversationInOtherTerminal = launches.conversationInOtherTerminal
    this.mobileChatForks = launches.mobileChatForks
    this.chatAvailability = new LazyStructuredAgentAvailability(() => deps.host.store, deps.host)
  }

  /** Whom a chat's tab is for, where a person must be named (a close, a status): a worker no one
   *  started has no tab, so it is the host's, which holds nothing of it. */
  chatTabPerson(sessionId: string): TabPerson {
    const person = this.chatTabPersonOf(sessionId)
    return person === 'no-one' ? HOST_STATE_PERSON : person
  }

  /** Whom a chat's tab is for. A worker's is its Run's (`workerTabPerson`). Any other chat's is its
   *  stamp, whom it was created for: one in an agent's Home that acts for one of its teammates alone
   *  is theirs (their Home Chat, a New chat they started); every other chat is the owner's. */
  chatTabPersonOf(sessionId: string): NewChatTabPerson {
    return chatTabPersonOf(this.deps.host.service, this.bots(), sessionId)
  }

  /** Every person a gone chat's tab must close for: the owner, and each teammate holding it. */
  chatTabPeople(sessionId: string): TabPerson[] {
    return this.personChatTabs.people(sessionId)
  }

  /** The teammate's own workspace a person's chat tab in `worktreeId` lands in; null for the host's. */
  teammateChatList(person: TabPerson, worktreeId: string): string | null {
    return this.personChatTabs.listOf(person, worktreeId)
  }

  /** Whether the teammate a chat in their agent's Home is for still holds its tab in their own
   *  workspace, which the host's tab table never records. */
  teammateListsChat(sessionId: string, workspaceId: string): boolean {
    if (!sharedHomeAgent(workspaceId, this.bots())) {
      return false
    }
    const list = this.personChatTabs.listOf(this.chatTabPerson(sessionId), workspaceId)
    return list !== null && this.personChatTabs.holds(list, sessionId)
  }

  /** Snapshot of all chat sessions currently held in any teammate's tab list. */
  teammateChatTabSessionIds(): ReadonlySet<string> {
    return this.personChatTabs.teammateHeldSessionIds()
  }

  /** A workspace's chat tabs, from the tab state alone: no PTY inventory, which only terminal tabs need.
   *  Bot reads (chats tree, Activity, Look around) ask this for a bot home, which has no terminals. */
  async listChatSessionTabs(worktreeId: string): Promise<{ sessionId: string; title: string }[]> {
    const { tabs } = this.deps
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
      allowAttachedWindow: true,
      onlyRuntimeOwnedTerminals: true
    })
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const snapshot = await tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: false
    })
    return snapshot.tabs.flatMap((tab) =>
      tab.type === 'agent-session' ? [{ sessionId: tab.sessionId, title: tab.title }] : []
    )
  }

  hasPublishedStructuredAgentSessionTab(
    workspaceId: string,
    sessionId: string,
    expectedTabId?: string | null
  ): boolean {
    return this.localChatTabs.isPublished(workspaceId, sessionId, expectedTabId)
  }

  isActiveStructuredAgentSessionTab(workspaceId: string, sessionId: string): boolean {
    return this.localChatTabs.isActive(workspaceId, sessionId)
  }

  currentLocalStructuredSessionPresentation(
    sessionId: string
  ): { worktreeId: string; tabId: string } | null {
    return this.localChatTabs.presentation(sessionId)
  }

  captureStructuredAgentSessionPresentation(
    sessionId: string
  ): ReturnType<typeof captureStructuredSessionPresentation> {
    const { host, tabs } = this.deps
    return captureStructuredSessionPresentation(sessionId, {
      raw: this.currentLocalStructuredSessionPresentation(sessionId),
      saved: host.store?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).unifiedTabs ?? {},
      pending: tabs.queueChatTabChanges.pendingOpens()
    })
  }

  publishStructuredAgentSessionTab(
    ...args: Parameters<ChatTabPublisher['publish']>
  ): Promise<void> {
    return this.chatTabPublisher.publish(...args)
  }

  projectStructuredAgentSessionTab(input: StructuredSessionRawPublicationInput): void {
    this.chatTabPublisher.project(input)
  }

  projectVisibleStructuredAgentSessionTabs(sessionIds: Iterable<string>): void {
    this.visibleChatTabs.publish(sessionIds)
  }

  retireStructuredAgentSessionTabFromSnapshot(
    sessionId: string,
    expectedTabId?: string,
    expectedWorktreeId?: string
  ): boolean {
    return this.localChatTabs.retire(sessionId, expectedTabId, expectedWorktreeId)
  }

  removeCapturedStructuredSessionSavedTabs(
    sessionId: string,
    targets: readonly { worktreeId: string; tabId: string }[]
  ): void {
    this.deps.tabs.queueChatTabChanges(
      capturedStructuredSessionSavedTabChanges(sessionId, targets, {
        sessionOf: (id) => this.deps.sessions.getWorkspaceSessionForWorktree(id),
        currentRaw: () => this.currentLocalStructuredSessionPresentation(sessionId),
        eligible: () => this.localChatTabs.mayChangeSavedTab({ close: sessionId })
      })
    )
  }

  holdChatTabPlace(sessionId: string): (nextSessionId: string) => void {
    return holdChatTabPlace(this.deps.tabs, sessionId)
  }

  refreshStructuredConversationTabTitle(
    workspaceId: string,
    sessions: string | ReadonlySet<string>
  ): void {
    const ids = typeof sessions === 'string' ? new Set([sessions]) : sessions
    // Each teammate's own workspace in the Home retitles its rows as the Home does.
    for (const list of [workspaceId, ...this.personChatTabs.listsOf(workspaceId)]) {
      this.retitleConversations(list, ids)
    }
  }

  /** The window follows a listed active chat only on its own intent (#5435), so a focused launch names it.
   *  `inPlace` selects it in its own workspace while the window stays where it is. True when a window
   *  took the request. */
  focusLaunchedChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    options: FocusEditorTabOptions = { userInitiated: true }
  ): boolean {
    const { window, catalog } = this.deps
    const tabId = structuredAgentSessionHostTabId(sessionId)
    const notifier = window.windowNotifierFor(worktreeId)
    const sent = notifier?.focusEditorTab?.(tabId, worktreeId, options) === true
    if (notifier && 'userInitiated' in options) {
      window.windowOwnership.focusSecondaryTabOwner(
        catalog.resolveWorkspaceIdentity(worktreeId),
        tabId
      )
    }
    return sent
  }

  /** Shows an open chat's workspace and selects its tab, as `terminalFocus` reveals a pane: false when
   *  the tab is not open, no window took it, or a newer focus request won. */
  focusStructuredAgentSessionTab(
    workspaceId: string,
    sessionId: string,
    assertCallerActive?: () => void
  ): Promise<boolean> {
    return focusOpenChatTab(this.deps.queries.terminalFocus.navigations, {
      sessionId,
      isOpen: () => this.hasPublishedStructuredAgentSessionTab(workspaceId, sessionId),
      show: () => this.focusLaunchedChatInHostWindow(workspaceId, sessionId),
      assertCallerActive
    })
  }

  resolveLocalStructuredSessionSnapshotWorktreeId(worktreeId: string): string {
    return this.deps.tabs.mobileSessionTabsByWorktree.has(worktreeId)
      ? worktreeId
      : (this.resolveLocalStructuredSessionSnapshotDestination(worktreeId) ?? worktreeId)
  }

  resolveLocalStructuredSessionSnapshotDestination(worktreeId: string): string | null {
    const { host, sessions, tabs } = this.deps
    return resolveRuntimeLocalStructuredSessionSnapshotDestination(
      tabs.mobileSessionTabsByWorktree,
      sessions.workspaceSessions,
      host.store,
      worktreeId
    )
  }

  /** Starts the saved-chat open early; the next startup restoration consumes this attempt. */
  beginStructuredAgentSessionStartupOpen(
    maintenanceAfter: Promise<void>,
    open?: AgentSessionRecordStoreStartupOpen
  ): void {
    this.structuredSessionStartup.useOpen(
      open ??
        startLocalAgentSessionRecordStoreOpen(
          this.deps.host.recordStoreLocation(),
          maintenanceAfter
        )
    )
  }

  prepareStructuredAgentSessionStartupRestoration(): Promise<void> {
    return this.structuredSessionStartup.prepare()
  }

  restoreStructuredAgentSessionTabs(): Promise<void> {
    return this.structuredSessionStartup.restoreTabs()
  }

  prepareStructuredAgentSessionRevealWorkspace(
    location: AgentSessionExecutionLocation
  ): ReturnType<typeof prepareStructuredWorkspaceAuthority> {
    return prepareStructuredWorkspaceAuthority(this.deps.host.requireStore(), location, (repo) =>
      this.deps.catalog.repoScans.list(repo)
    )
  }

  /** Whether another local pane's terminal may still run this conversation. */
  mayRunInAnotherTerminal(session: RefusedPaneResume, ownPaneKey: string): Promise<boolean> {
    return this.conversationInOtherTerminal.mayRun(session, ownPaneKey)
  }

  /** Subscribe from first use; returns the release function. */
  subscribeStructuredAgentAvailability(read: StructuredAgentAvailabilityReader): () => void {
    return this.chatAvailability.subscribe(read)
  }

  private bots(): readonly Bot[] {
    return this.deps.host.store?.getBots() ?? []
  }

  private retitleConversations(workspaceId: string, ids: ReadonlySet<string>): void {
    const { tabs } = this.deps
    const list = this.resolveLocalStructuredSessionSnapshotWorktreeId(workspaceId)
    const snapshot = tabs.mobileSessionTabsByWorktree.get(list)
    if (!snapshot) {
      return
    }
    const nameFor = structuredConversationTabNamer(list, tabs.savedWorkspaceTabs(list))
    const next = retitleConversationsAndForks(snapshot, ids, nameFor)
    if (next) {
      tabs.emitMobileSessionTabsSnapshot(tabs.storeMobileSessionSnapshot(list, next))
    }
  }
}
