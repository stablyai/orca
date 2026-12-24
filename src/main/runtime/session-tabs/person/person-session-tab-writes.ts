// The writes to a person's own list in an agent's Home (teammate-rules.ts, rule 4). Every write names
// its person (`TabPerson`): a user action the caller's, a system write the chat's stamp
// (`chatTabPerson`). A teammate person's chat tab lands in their own workspace (`PersonChatTabs`);
// an owner person's goes to the host's list.
import { chatTabPersonOf, sharedHomeAgent } from '../../../bots/team-share/chat-tab-person'
import type { ClientPageList } from '../../browser/client-pages/runtime-browser-client-page'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  homeTabListOf,
  HOST_STATE_PERSON,
  type NewChatTabPerson,
  type TabListRef,
  type TabPerson,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '../../../../shared/automations/history/automation-run'
import type {
  StructuredSessionRawPublicationInput,
  StructuredSessionTabPublicationInput
} from '../chat/structured-session-tab-publication'
import type { ChatTabChange } from '../chat/agent-session-tab-layout'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { PersonChatTabs } from './person-chat-tabs'
import { randomUUID } from 'node:crypto'
import type { RuntimeEdgeCommandSurface } from '../../construction/runtime-edge-command-controller'
import { OrcaRuntimeWithPersonSessionTabs } from './person-session-tab-publication'
import { holderOfTabList, personTabListOf } from './person-workspace-target'
import type { OrcaRuntimeWithPerformMobileSessionPtyRecordsRefresh as ActivationMethods } from '../../session-lifecycle/projection/perform-mobile-session-pty-records-refresh'
import type { OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession as HydrationMethods } from '../restoration/mobile-session-hydration'

/** A chat tab write: the publication, and the person it is for. */
export type PersonChatTabPublication = StructuredSessionTabPublicationInput & { person: TabPerson }

export abstract class OrcaRuntimeWithPersonSessionTabWrites extends OrcaRuntimeWithPersonSessionTabs {
  abstract listAutomationRuns(): readonly ReadonlyAutomationRun[]
  abstract showAutomation(id: string): Automation
  abstract restoreStructuredAgentSessionTabs(): Promise<void>
  abstract notifyMobileSessionTabsChanged(worktreeId?: string): void
  protected abstract persistClientHostedBrowserPagesForWorktree(worktreeId: string): void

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

  declare readonly browserTabCreate: RuntimeEdgeCommandSurface['browserTabCreate']
  declare readonly browserTabClose: RuntimeEdgeCommandSurface['browserTabClose']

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
   *  `browserTabListOf`): stamped as its page is published, so no host list ever shows it. */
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

  /** The one way a browser page's change is announced, from every page write and client-page path:
   *  only the list that holds the page (its workspace) hears, and saves it. */
  notifyBrowserPageList(page: ClientPageList): void {
    this.notifyMobileSessionTabsChanged(page.workspaceId)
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
