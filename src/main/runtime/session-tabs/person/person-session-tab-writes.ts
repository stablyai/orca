// The writes to a person's own list in an agent's Home (teammate-rules.ts, rule 4). Every write names
// its person (`TabPerson`): a user action the caller's, a system write the chat's stamp
// (`chatTabPerson`). A teammate person's chat tab lands in their own workspace (`PersonChatTabs`);
// an owner person's goes to the host's list.
import { OrcaRuntimeWithRuntimeId } from '../../construction/runtime-identity-state'
import { TeammateWorkspaceFrames, TeammateWorkspaceEnding } from './teammate-workspace-frame'
import { SessionTabListOwners } from './session-tab-list-owners'
import { ClientTabListReads } from './client-tab-list-reads'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import type { BotShareDevices } from '../../../bots/team-share/bot-share-access'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { HeldPageStarts, heldPageOf } from './teammate-workspace-surfaces'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as Projection } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { RuntimeSessionTabsPublication as Publication } from '../publication/runtime-session-tabs-publication'
import { createKeyedTrailingEdgeCoalescer } from '../../client/events/keyed-trailing-edge-coalescer'
import { chatTabPersonOf, sharedHomeAgent } from '../../../bots/team-share/chat-tab-person'
import type { ClientPageList } from '../../browser/client-pages/runtime-browser-client-page'
import {
  homeTabListOf,
  HOST_STATE_PERSON,
  type NewChatTabPerson,
  type TabListRef,
  type TabPerson,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'
import type { RuntimeAutomationCommandSurface } from '../../integrations/automations/runtime-automation-command-surface'
import type {
  StructuredSessionRawPublicationInput,
  StructuredSessionTabPublicationInput
} from '../chat/structured-session-tab-publication'
import type { ChatTabChange } from '../chat/agent-session-tab-layout'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { PersonChatTabs } from './person-chat-tabs'
import { randomUUID } from 'node:crypto'
import { MobileSessionTabListeners } from '../publication/mobile-session-tab-listeners'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import type { RuntimeEdgeCommandSurface } from '../../construction/runtime-edge-command-controller'
import { holderOfTabList, personTabListOf } from './person-workspace-target'
import type { OrcaRuntimeWithMobileSessionTabActivation as ActivationMethods } from '../../session-lifecycle/projection/mobile-session-tab-activation'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree as HydrationMethods } from '../restoration/mobile-session-membership'

/** A chat tab write: the publication, and the person it is for. */
export type PersonChatTabPublication = StructuredSessionTabPublicationInput & { person: TabPerson }

export abstract class OrcaRuntimeWithPersonSessionTabWrites extends OrcaRuntimeWithRuntimeId {
  /** Set by the RPC server once it starts (`OrcaRuntimeWithBots`). */
  declare botShareDevices: BotShareDevices | null

  protected abstract getMobileSessionTabsForWorktree(
    ...args: Parameters<Publication['getMobileSessionTabsForWorktree']>
  ): ReturnType<Publication['getMobileSessionTabsForWorktree']>
  protected abstract projectMobileSessionTabsForClient(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId?: string
  ): RuntimeMobileSessionTabsResult
  protected abstract getMobileSessionProjectionHost(): ReturnType<
    Projection['getMobileSessionProjectionHost']
  >
  protected abstract toMobileSessionTabsResult(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsResult
  abstract getExplicitSessionWorktreeIdSelector(selector: string | undefined): string | null
  abstract listMobileSessionTabs(
    worktreeSelector: string,
    clientNavigationId?: string,
    options?: { includeInitialSurfaceLaunch?: true; includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult>

  abstract currentLocalStructuredSessionPresentation(
    sessionId: string
  ): { worktreeId: string; tabId: string } | null

  abstract restoreStructuredAgentSessionTabs(): Promise<void>
  abstract notifyMobileSessionTabsChanged(worktreeId?: string, change?: 'metadata'): void

  abstract projectStructuredAgentSessionTab(input: StructuredSessionRawPublicationInput): void
  protected abstract changeWindowlessChatTabs(
    worktreeId: string,
    changes: readonly ChatTabChange[]
  ): Promise<void>
  protected abstract emitMobileSessionTabsSnapshot(snapshot: RuntimeMobileSessionTabsSnapshot): void
  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...args: Parameters<HydrationMethods['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']>
  ): ReturnType<HydrationMethods['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']>
  abstract getStatusTabList(identity: {
    paneKey: string
    worktreeId?: string
    terminalHandle?: string
  }): TabListRef | null

  abstract activateMobileSessionTab(
    ...args: Parameters<ActivationMethods['activateMobileSessionTab']>
  ): ReturnType<ActivationMethods['activateMobileSessionTab']>

  declare listAutomationRuns: RuntimeAutomationCommandSurface['listAutomationRuns']
  declare showAutomation: RuntimeAutomationCommandSurface['showAutomation']
  declare readonly browserTabCreate: RuntimeEdgeCommandSurface['browserTabCreate']
  declare readonly browserTabClose: RuntimeEdgeCommandSurface['browserTabClose']

  protected readonly heldPageStarts = new HeldPageStarts()

  readonly teammateWorkspaceFrames = new TeammateWorkspaceFrames({
    getStore: () => this.store,
    hydrate: (list) => {
      this.browserMetadataChanges.flush(list)
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list)
    },
    getRows: (list) => this.mobileSessionTabsByWorktree.get(list),
    storeRows: (list, rows) => this.storeMobileSessionSnapshot(list, rows),
    emptyResult: (...empty) => this.agentSenderFrames.emptyFrame(...empty),
    toResult: (rows) => this.toMobileSessionTabsResult(rows),
    withSenders: (frame) => this.agentSenderFrames.withSenders(frame),
    projectForClient: (...frame) => this.projectMobileSessionTabsForClient(...frame)
  })

  readonly teammateWorkspaceEnding = new TeammateWorkspaceEnding({
    getStore: () => this.store,
    getPtys: () => this.ptysById,
    getPtyController: () => this.ptyController,
    getListedWorkspaces: () => this.mobileSessionTabsByWorktree.keys(),
    removeWorkspace: (store, key) => this.removeWorktreeMetadataAndHistory(store, key)
  })

  protected readonly sessionTabListOwners = new SessionTabListOwners({
    getStore: () => this.store,
    getBots: () => this.store?.getBots?.() ?? [],
    getShareDevices: () => this.botShareDevices,
    getSelections: () => this.clientSessionTabSelections
  })

  protected readonly mobileSessionTabListeners = new MobileSessionTabListeners({
    reconciliation: this.clientHostedPageReconciliation,
    graph: this.graphAuthority,
    statusReplicas: () => windowStatusReplicaPool(this),
    flushPendingChanges: () => this.sessionTabsPublication.flushAllScheduled(),
    listNameOf: (...client) => this.sessionTabListOwners.listNameOf(...client),
    listenerRemoved: () => this.agentSenderFrames.releaseHistoryIfUnobserved(),
    lastListenerRemoved: () => this.mobileSessionTabsAgentStatusHeartbeat.cancelPending()
  })

  readonly clientTabLists = new ClientTabListReads(
    {
      getBots: () => this.store?.getBots?.() ?? [],
      explicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
      resolveWorkspace: (selector) => this.resolveWorkspaceSelector(selector),
      projectForClient: (...frame) => this.projectMobileSessionTabsForClient(...frame),
      getHostTabs: (...tabs) => this.getMobileSessionTabsForWorktree(...tabs),
      listTabs: (...tabs) => this.listMobileSessionTabs(...tabs)
    },
    this.sessionTabListOwners,
    this.teammateWorkspaceFrames
  )

  /** Reads the saved lists and devices' picks, and keeps both saved in their one field. */
  protected wireSessionTabLists(persisted: PersistedMobileClientTabSelections | undefined): void {
    getRuntimeBrowserPageRegistry(this).setHolderLookup((pageId) =>
      heldPageOf(this.heldPageStarts, this.store, pageId)
    )
    this.sessionTabListOwners.attach(persisted)
  }

  protected readonly personChatTabs = new PersonChatTabs({
    snapshots: () => this.mobileSessionTabsByWorktree,
    storeSnapshot: (list, snapshot) => this.storeMobileSessionSnapshot(list, snapshot),
    emit: (snapshot) => this.emitMobileSessionTabsSnapshot(snapshot),
    savedLists: () => this.store?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION),
    saveChanges: (list, changes) => this.changeWindowlessChatTabs(list, changes),
    hydrateList: (list) => this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list),
    project: (input) => this.projectStructuredAgentSessionTab(input),
    forgetTabs: (list, tabIds) => this.clientSessionTabSelections.forgetTabs(list, tabIds),
    restoring: () =>
      void this.restoreStructuredAgentSessionTabs().catch((error: unknown) =>
        console.warn('[session-tabs] restoring chat tabs failed:', error)
      ),
    agents: () => this.store?.getBots?.() ?? []
  })

  /** A teammate's browser tab create, filed into their own list `list` (resolved once at admission,
   *  `CallerTabLists.browserListOf`): stamped as its page is published, so no host list ever shows it. */
  async createOwnListBrowserTab(
    params: Parameters<RuntimeEdgeCommandSurface['browserTabCreate']>[0],
    caller: Parameters<RuntimeEdgeCommandSurface['browserTabCreate']>[1],
    list: string
  ): Promise<{ browserPageId: string }> {
    const { home, holder: listHolder } = holderOfTabList(list)
    if (!listHolder) {
      throw new Error('teammate_tab_list_required')
    }
    const browserPageId = params.page ?? randomUUID()
    const created = await this.heldPageStarts.whileStarting(browserPageId, listHolder, () =>
      this.browserTabCreate({ ...params, worktree: `id:${home}`, page: browserPageId }, caller)
    )
    if (params.activate !== false) {
      // Their device shows what it opened; no other list's pick moves.
      await this.activateMobileSessionTab(`id:${home}`, browserPageId, undefined, {
        person: listHolder,
        navigation: 'caller',
        clientNavigationId: caller?.pairedDeviceId,
        notifyClients: true
      })
    }
    return created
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
    return chatTabPersonOf(this, this.store?.getBots?.() ?? [], sessionId)
  }

  /** The workspace a person's tab write lands in (`personTabListOf`). */
  protected personTabListOf(person: TabPerson, worktreeId: string): string {
    return personTabListOf(this.store?.getBots?.() ?? [], worktreeId, person)
  }

  /** The list a person's write lands in, in this workspace. */
  protected homeTabListOf(person: TabPerson, worktreeId: string): 'host' | TeammateTabListKey {
    return homeTabListOf(person, worktreeId, this.store?.getBots?.() ?? [])
  }

  private browserMetadataClosing = false
  protected readonly pendingBrowserMetadata = new Map<string, number>()
  protected readonly browserMetadataChanges = createKeyedTrailingEdgeCoalescer(
    (list) => {
      const failures = this.pendingBrowserMetadata.get(list)
      if (failures === undefined) {
        return
      }
      this.pendingBrowserMetadata.delete(list)
      try {
        this.notifyMobileSessionTabsChanged(list, 'metadata')
      } catch (error) {
        // The guest already received its acknowledgement. Retry the latest rows on the same timer.
        if (!this.browserMetadataClosing && failures < 4) {
          this.pendingBrowserMetadata.set(list, failures + 1)
          this.browserMetadataChanges.schedule(list)
          return
        }
        console.warn('[browser-host-lease] metadata publication failed:', error)
      }
    },
    { flushMs: 50, maxWaitMs: 100 }
  )

  flushBrowserMetadataChanges(): void {
    // An RPC can still arrive while shutdown waits for the transport to stop.
    this.browserMetadataClosing = true
    this.browserMetadataChanges.flushAll()
  }

  protected cancelBrowserMetadataChanges(list: string): void {
    this.pendingBrowserMetadata.delete(list)
    this.browserMetadataChanges.cancel(list)
  }

  /** The one way a browser page's change is announced, from every page write and client-page path:
   *  only the list that holds the page (its workspace) hears, and saves it. */
  notifyBrowserPageList(page: ClientPageList, change?: 'metadata'): void {
    if (change === 'metadata' && !this.browserMetadataClosing) {
      this.pendingBrowserMetadata.set(page.workspaceId, 0)
      this.browserMetadataChanges.schedule(page.workspaceId)
      return
    }
    this.notifyMobileSessionTabsChanged(page.workspaceId, change)
  }

  /** The chat tab write (reveal, create, Fork, publish) for the person it names: true when that is a
   *  teammate's own workspace, which then holds the tab; false leaves it to the host's list. */
  protected publishPersonChatTab(input: PersonChatTabPublication): boolean {
    const list = this.personChatTabs.listOf(input.person, input.workspaceId)
    if (!list) {
      return false
    }
    input.workspaceAuthority?.check()
    const saving = this.personChatTabs.open(list, {
      sessionId: input.sessionId,
      agent: input.agent,
      activate: input.activate,
      ...(input.notify === false ? { notify: false } : {}),
      ...(input.placement ? { placement: input.placement } : {})
    })
    input.workspaceAuthority?.saving(saving)
    input.workspaceAuthority?.committed()
    input.capture?.({
      tableId: null,
      personList: list,
      presentation: {
        raw: this.currentLocalStructuredSessionPresentation(input.sessionId),
        saved: []
      }
    })
    return true
  }

  /** The teammate's own workspace a person's chat tab in `worktreeId` lands in; null for the host's. */
  teammateChatList(person: TabPerson, worktreeId: string): string | null {
    return this.personChatTabs.listOf(person, worktreeId)
  }

  /** Whether the teammate a chat in their agent's Home is for still holds its tab in their own
   *  workspace, which the host's tab table never records. */
  teammateListsChat(sessionId: string, workspaceId: string): boolean {
    if (!sharedHomeAgent(workspaceId, this.store?.getBots?.() ?? [])) {
      return false
    }
    const list = this.personChatTabs.listOf(this.chatTabPerson(sessionId), workspaceId)
    return list !== null && this.personChatTabs.holds(list, sessionId)
  }

  /** Every person a gone chat's tab must close for: the owner, and each teammate holding it. */
  chatTabPeople(sessionId: string): TabPerson[] {
    return this.personChatTabs.people(sessionId)
  }

  /** Snapshot of all chat sessions currently held in any teammate's tab list. */
  teammateChatTabSessionIds(): ReadonlySet<string> {
    return this.personChatTabs.teammateHeldSessionIds()
  }

  /** Call before a chat is closed for its replacement. The returned call shows the replacement on
   *  each device that was showing that chat; this computer's window keeps its own split groups. */
  holdChatTabPlace(sessionId: string): (nextSessionId: string) => void {
    const rowOf = (worktreeId: string, chat: string) =>
      this.mobileSessionTabsByWorktree
        .get(worktreeId)
        ?.tabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === chat)
    const places = [...this.mobileSessionTabsByWorktree.keys()].flatMap((worktreeId) => {
      const row = rowOf(worktreeId, sessionId)
      return row
        ? [{ worktreeId, move: this.clientSessionTabSelections.holdShownTab(worktreeId, row.id) }]
        : []
    })
    return (nextSessionId) => {
      for (const { worktreeId, move } of places) {
        const next = rowOf(worktreeId, nextSessionId)
        if (next && move(next.id)) {
          this.notifyMobileSessionTabsChanged(worktreeId)
        }
      }
    }
  }

  /** Closes a chat's tab for each person, once per list: a teammate's in their own Home closes their
   *  own tab only. `hostList` says whether one of them is the host's list, which the caller closes. */
  closeChatTabs(input: {
    people: readonly TabPerson[]
    sessionId: string
  }): Promise<{ hostList: boolean }> {
    return this.personChatTabs.closeFor(input.people, input.sessionId)
  }
}
