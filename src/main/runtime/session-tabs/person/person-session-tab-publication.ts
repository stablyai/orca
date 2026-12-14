// Whose tab list a client reads and writes (teammate-rules.ts, rule 4): the routing, the guards on the
// host's list and window, the reads of a teammate's own list, and its lifetime (that of their share).
// The writes are in person-session-tab-writes.ts.
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { BotShareDevices } from '../../../bots/team-share/bot-share-access'
import {
  isTeammateViewDevice,
  teammateOfViewDevice
} from '../../../bots/team-share/teammate-view-caller'
import {
  isTeammateTabList,
  tabOwnerOf,
  teammateTabListKey,
  viewedTabListOf,
  type TabListPerson,
  type TabOwner,
  type TabTeammate,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'
import { BOT_HOME_NAME, ownerHomeName } from '../../../../shared/bots/bot-home-of'
import { hostOwnerName } from '../../../bots/team-share/bot-share-scoped-view'
import { botHomeSessionId } from '../chat/bot-home-snapshot'
import {
  sessionTabListName,
  type SessionTabListName
} from '../../client/navigation/client-session-tab-selection'
import { OrcaRuntimeWithRuntimeId } from '../../construction/runtime-identity-state'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import {
  readerOfTabList,
  tabListOfPty,
  tabOwnerOfDevice,
  windowOwns
} from './person-workspace-target'
import { HeldPageStarts, heldPageOf } from './teammate-workspace-surfaces'
import {
  structuredConversationForked,
  titleStructuredConversationTabs
} from '../chat/structured-conversation-tab-title'
import {
  structuredConversationTabNamer,
  type SavedTabs
} from '../chat/structured-conversation-tab-namer'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import { projectTabsWithBotHomePins } from '../../session-lifecycle/projection/bot-home-pinned-projection'
import { withTeammateTabListChangedAt } from '../../../persistence/loading-store/workspace-sessions/teammate-tab-list-stamp'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as Projection } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as Publication } from '../publication/session-tabs-change-publication'

type OwnList = { person: TeammateTabListKey; worktreeId: string }

export abstract class OrcaRuntimeWithPersonSessionTabs extends OrcaRuntimeWithRuntimeId {
  /** Set by the RPC server once it starts (`OrcaRuntimeWithBots`). */
  declare botShareDevices: BotShareDevices | null

  protected abstract createMobileSessionTabsDelivery(
    ...args: Parameters<Publication['createMobileSessionTabsDelivery']>
  ): ReturnType<Publication['createMobileSessionTabsDelivery']>
  protected abstract withMobileSessionTabSenders(
    result: RuntimeMobileSessionTabsResult
  ): RuntimeMobileSessionTabsResult
  protected abstract getMobileSessionTabsForWorktree(
    ...args: Parameters<Publication['getMobileSessionTabsForWorktree']>
  ): ReturnType<Publication['getMobileSessionTabsForWorktree']>
  protected abstract emitMobileSessionTabsSnapshotToClient(
    ...args: Parameters<Publication['emitMobileSessionTabsSnapshotToClient']>
  ): ReturnType<Publication['emitMobileSessionTabsSnapshotToClient']>
  protected abstract projectMobileSessionTabsForClient(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId?: string
  ): RuntimeMobileSessionTabsResult
  protected abstract getMobileSessionProjectionHost(): ReturnType<
    Projection['getMobileSessionProjectionHost']
  >
  abstract getExplicitSessionWorktreeIdSelector(selector: string | undefined): string | null
  /** A teammate's own workspace as their devices read it: their Home (`toWireTabList`), projected
   *  for `projectFor`'s picks first when given. */
  protected abstract teammateWorkspaceFrame(
    list: string,
    includeAgentSenders?: boolean,
    projectFor?: { clientNavigationId: string | undefined }
  ): RuntimeMobileSessionTabsResult
  /** A teammate's own workspace as the host keeps it, under its own key. */
  protected abstract teammateWorkspaceSnapshot(
    list: string,
    includeAgentSenders?: boolean
  ): RuntimeMobileSessionTabsResult
  abstract listMobileSessionTabs(
    worktreeSelector: string,
    clientNavigationId?: string,
    options?: { includeInitialSurfaceLaunch?: true; includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult>

  abstract currentLocalStructuredSessionPresentation(
    sessionId: string
  ): { worktreeId: string; tabId: string } | null

  /** Whose tab list a client reads and writes in a workspace. No client, or a client that is not a
   *  teammate's device, is the host's. */
  protected tabOwnerOfClient(clientNavigationId: string | undefined, worktreeId: string): TabOwner {
    return tabOwnerOfDevice(
      worktreeId,
      this.teammateOfClient(clientNavigationId),
      this.store?.getBots?.() ?? []
    )
  }

  /** The teammate a client is a device of: their own device, or the owner's view of their workspace. */
  private teammateOfClient(clientNavigationId: string | undefined): TabTeammate | null {
    return clientNavigationId
      ? (teammateOfViewDevice(clientNavigationId) ??
          this.botShareDevices?.teammateOfDevice(clientNavigationId) ??
          null)
      : null
  }

  protected sessionTabListOf(
    clientNavigationId: string | undefined,
    worktreeId: string
  ): SessionTabListName {
    return sessionTabListName(this.tabOwnerOfClient(clientNavigationId, worktreeId))
  }

  /** Reads the saved lists and devices' picks, and keeps both saved in their one field. */
  protected wireSessionTabLists(persisted: PersistedMobileClientTabSelections | undefined): void {
    if (persisted) {
      this.clientSessionTabSelections.hydrate(persisted)
    }
    getRuntimeBrowserPageRegistry(this).setHolderLookup((pageId) =>
      heldPageOf(this.heldPageStarts, this.store, pageId)
    )
    const bots = () => this.store?.getBots?.() ?? []
    this.clientSessionTabSelections.setPersistListener(() => this.persistSessionTabLists())
    // Until the share devices load, a device in an agent's Home may be a teammate's: left alone.
    this.clientSessionTabSelections.setTabOwnerResolver((client, worktreeId) =>
      this.botShareDevices || tabOwnerOf(worktreeId, null, bots()) === 'shared'
        ? this.tabOwnerOfClient(client, worktreeId)
        : null
    )
    // A view, or a teammate's device outside their own list, never follows another person's pick.
    this.clientSessionTabSelections.setListFollowerResolver(
      (client, worktreeId) =>
        !isTeammateViewDevice(client) &&
        (!this.botShareDevices?.teammateOfDevice(client) ||
          isTeammateTabList(this.tabOwnerOfClient(client, worktreeId)))
    )
  }

  private persistSessionTabLists(): void {
    this.store?.setMobileClientTabSelections?.(this.clientSessionTabSelections.serialize())
  }

  protected sessionTabListDeliverySource(list: SessionTabListName, worktreeId: string): unknown {
    return this.mobileSessionTabsByWorktree.deliverySource(
      list === 'host' ? worktreeId : tabListOfPty({ worktreeId, holder: list })
    )
  }

  protected readonly heldPageStarts = new HeldPageStarts()

  /** Chat tabs titled for the list's reader (`readerOfTabList`), and their Home pinned: the host's
   *  list (the owner's), or a teammate's own (theirs, its chats named as their Home). */
  protected titledSessionTabsResult(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    savedTabs: SavedTabs = () => undefined,
    projectionHost?: RuntimeMobileSessionProjectionHost
  ): RuntimeMobileSessionTabsResult {
    const { home, reader: of } = readerOfTabList(snapshot.worktree)
    const namer = structuredConversationTabNamer(home, savedTabs)
    // On a teammate's list the owner's Home goes by the owner's name, unless renamed.
    const ownersHome = of === 'owner' ? null : botHomeSessionId(this.store, home)
    const named = (sessionId: string): string | null => {
      const name = namer(sessionId)
      return sessionId === ownersHome && name === BOT_HOME_NAME
        ? ownerHomeName(hostOwnerName())
        : name
    }
    const titled = titleStructuredConversationTabs(snapshot, named, structuredConversationForked)
    const pinned = projectTabsWithBotHomePins(
      this.store,
      titled,
      projectionHost ?? this.getMobileSessionProjectionHost(),
      {
        home,
        of
      }
    )
    return withTeammateTabListChangedAt(
      pinned,
      this.store?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
    )
  }

  /** A teammate's own list in this workspace, projected for the client's picks when `project`; null
   *  when the client reads the host's. */
  protected ownSessionTabListFrame(
    worktreeId: string,
    clientNavigationId: string | undefined,
    includeAgentSenders?: boolean,
    project = false
  ): RuntimeMobileSessionTabsResult | null {
    const owner = this.tabOwnerOfClient(clientNavigationId, worktreeId)
    return isTeammateTabList(owner)
      ? this.teammateWorkspaceFrame(
          tabListOfPty({ worktreeId, holder: owner }),
          includeAgentSenders,
          project ? { clientNavigationId } : undefined
        )
      : null
  }

  /** The census a client reads, projected for it: a teammate's own Home list stands in for the
   *  host's there, empty or not. */
  protected projectSessionTabsCensus(
    frames: readonly RuntimeMobileSessionTabsResult[],
    clientNavigationId: string | undefined,
    includeAgentSenders?: boolean
  ): RuntimeMobileSessionTabsResult[] {
    const own = this.ownSessionTabListsOf(clientNavigationId)
    // No one reads a teammate's own workspace as it is; theirs stands in for the owner's Home.
    return [
      ...frames
        .filter(
          (frame) =>
            windowOwns(frame.worktree) && !own.some((list) => list.worktreeId === frame.worktree)
        )
        .map((frame) => this.projectMobileSessionTabsForClient(frame, clientNavigationId)),
      ...own.map((list) =>
        this.teammateWorkspaceFrame(
          tabListOfPty({ worktreeId: list.worktreeId, holder: list.person }),
          includeAgentSenders,
          { clientNavigationId }
        )
      )
    ]
  }

  private ownSessionTabListsOf(clientNavigationId: string | undefined): OwnList[] {
    const teammate = this.teammateOfClient(clientNavigationId)
    const bot = teammate && this.store?.getBots?.().find((entry) => entry.id === teammate.botId)
    const worktreeId = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
    return teammate && worktreeId ? [{ person: teammateTabListKey(teammate), worktreeId }] : []
  }

  /** The tab list a client reads in a workspace, before its own focus is applied, keyed as the host
   *  keeps it (a teammate's own workspace by its own key). */
  protected async sessionTabListOfClient(
    worktreeId: string,
    clientNavigationId: string | undefined
  ): Promise<RuntimeMobileSessionTabsResult> {
    const owner = this.tabOwnerOfClient(clientNavigationId, worktreeId)
    // A teammate's own workspace as the host keeps it: picks and navigation apply to it there.
    return isTeammateTabList(owner)
      ? this.teammateWorkspaceSnapshot(tabListOfPty({ worktreeId, holder: owner }), false)
      : await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: false
        })
  }

  /** The list a read of `person`'s tabs names (`viewedTabListOf`), as it is: no device's pick laid
   *  over it, so a watcher reads no one's focus and changes nothing by reading. */
  async listViewedSessionTabs(
    worktreeSelector: string,
    person: TabListPerson,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{ list: SessionTabListName; frame: RuntimeMobileSessionTabsResult }> {
    const worktreeId =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const list = viewedTabListOf(worktreeId, person, this.store?.getBots?.() ?? [])
    if (list === null) {
      throw new Error('unknown_tab_list_person')
    }
    return {
      list,
      frame: isTeammateTabList(list)
        ? this.teammateWorkspaceFrame(
            tabListOfPty({ worktreeId, holder: list }),
            options?.includeAgentSenders
          )
        : await this.listMobileSessionTabs(worktreeSelector, undefined, options)
    }
  }

  /** Whether a workspace a teammate's call names is their own Home; an unknown one is not. */
  async namesTeammateHome(worktreeSelector: string, teammate: TabTeammate): Promise<boolean> {
    const worktreeId =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector).then(
        (worktree) => worktree.id,
        () => null
      ))
    return (
      worktreeId !== null &&
      isTeammateTabList(tabOwnerOf(worktreeId, teammate, this.store?.getBots?.() ?? []))
    )
  }
}
