import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { SessionTabsPublication } from '../publication/session-tabs-publication'
import type { ChatTabChange } from './agent-session-tab-layout'
import { finishInterruptedChatMoves } from './interrupted-chat-moves'
import type { LocalChatTabs } from './local-chat-tabs'
import { restoredChatTabChanges } from './restored-chat-tab-changes'
import { filterRestorableStartupChatTabChanges } from './startup-chat-tab-batch'
import type { StructuredSessionLocations } from './structured-session-locations'
import type { StructuredSessionStartup } from './structured-session-startup'
import type { VisibleChatTabs } from './visible-chat-tabs'
import type { WorkspaceChatRecords } from './workspace-chat-records'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'

type RestoredChatTabsHost = {
  readonly startup: StructuredSessionStartup
  readonly workspaceChatRecords: WorkspaceChatRecords
  readonly visibleTabs: VisibleChatTabs
  readonly localChatTabs: LocalChatTabs
  readonly locations: StructuredSessionLocations
  getPublication(): SessionTabsPublication
  getStore(): RuntimeStore | null
  /** The chats whose tabs were saved when this run started. */
  readonly savedAtStart: ReadonlySet<string>
  hydrateSavedTabs(): void
  takesTabs(workspaceId: string): boolean
  applyLayoutCommand: WorkspaceLayouts['applyLayoutCommand']
  changeSavedTabs(
    batch: ReturnType<typeof filterRestorableStartupChatTabChanges>,
    eligible: (change: ChatTabChange) => boolean
  ): Promise<unknown>
  restorePersonTabs(): void
}

/** Puts the tabs of saved chats back in their workspaces, saved layout first, then the published lists. */
export class RestoredChatTabs {
  constructor(private readonly host: RestoredChatTabsHost) {}

  async restore(): Promise<void> {
    await this.host.startup.prepare()
    await this.host.workspaceChatRecords.reconcileMigratedFolders()
    const host = getStructuredAgentSessionHost()
    if (host?.tabs.getPersistedVisibleSessionTabIndex?.().present !== true) {
      await host?.deps?.store?.initializeSessionTabs?.().catch((error: unknown) =>
        host.deps.logger.warn('recording restored chat tabs failed', {
          scope: 'tab-index-seed',
          error
        })
      )
    }
    await host?.tabs.seedSessionTabs()
    const savedTabs = () =>
      this.host.getStore()?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).unifiedTabs ?? {}
    await finishInterruptedChatMoves(
      {
        locations: this.host.locations,
        records: this.host.workspaceChatRecords,
        takesTabs: (workspaceId) => this.host.takesTabs(workspaceId),
        savedTabs,
        applyLayoutCommand: (command) => this.host.applyLayoutCommand(command)
      },
      host?.tabs.listSessionTabs() ?? []
    )
    // Read after the wait: a repair or a person may have moved a chat.
    const sessions = host?.tabs.listSessionTabs() ?? []
    this.host.hydrateSavedTabs()
    // Every session here is of an agent this host registered: its store holds no other agent's records.
    const restored = sessions.flatMap((session) => {
      let sessionId = session.sessionId
      while (sessionId.startsWith('agent-session:')) {
        sessionId = sessionId.slice('agent-session:'.length)
      }
      return [{ ...session, agent: session.agent, sessionId }]
    })
    const changes = restoredChatTabChanges(
      savedTabs(),
      host,
      restored,
      this.host.savedAtStart,
      (id) => this.host.localChatTabs.isPresented(id)
    )
    await this.host.changeSavedTabs(
      filterRestorableStartupChatTabChanges(this.host.getStore(), changes),
      (change) => this.host.localChatTabs.mayChangeSavedTab(change)
    )
    // The host's saved visible rows are the host's own list (HOST_STATE_PERSON): only an owner
    // person's write makes one, so a teammate's chat the owner opened restores to the owner.
    const { changedWorktrees } = this.host.visibleTabs.projectRows(
      restored.filter((session) => host?.tabs.isSessionTabVisible(session.sessionId) === true)
    )
    this.host.restorePersonTabs()
    // This restore published quietly; subscribers still hold the frames that said "cannot tell".
    if (this.host.startup.settleInventory(Boolean(host))) {
      this.host.getPublication().publishAll()
    } else {
      this.host.getPublication().publishWorktrees(changedWorktrees)
    }
  }
}
