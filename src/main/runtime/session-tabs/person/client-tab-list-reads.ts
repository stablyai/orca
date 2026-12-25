import type { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs as SurfaceReads } from '../../session-lifecycle/projection/build-headless-mobile-session-browser-tabs'
import type { Bot } from '#shared/bots/bot-record-schemas'
import type { SessionTabListOwners } from './session-tab-list-owners'
import type { TeammateWorkspaceFrames } from './teammate-workspace-frame'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  teammateTabListKey,
  isTeammateTabList,
  viewedTabListOf,
  type TeammateTabListKey,
  type TabListPerson
} from '../../../bots/team-share/teammate-rules'
import { windowOwns, tabListOfPty } from './person-workspace-target'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as Publication } from '../publication/session-tabs-change-publication'

type OwnList = { person: TeammateTabListKey; worktreeId: string }

export type ClientTabListReadsHost = {
  getBots(): readonly Bot[]
  explicitWorktreeId(selector: string): string | null
  resolveWorkspace(selector: string): Promise<{ id: string }>
  projectForClient(
    frame: RuntimeMobileSessionTabsResult,
    clientNavigationId: string | undefined
  ): RuntimeMobileSessionTabsResult
  getHostTabs: Publication['getMobileSessionTabsForWorktree']
  listTabs: SurfaceReads['listMobileSessionTabs']
}

/** Reads the tab list a client or a watcher names: the host's, or a teammate's own. */
export class ClientTabListReads {
  constructor(
    private readonly host: ClientTabListReadsHost,
    private readonly owners: SessionTabListOwners,
    private readonly teammateFrames: TeammateWorkspaceFrames
  ) {}

  /** A teammate's own list in this workspace, projected for the client's picks when `project`; null
   *  when the client reads the host's. */
  ownFrame(
    worktreeId: string,
    clientNavigationId: string | undefined,
    includeAgentSenders?: boolean,
    project = false
  ): RuntimeMobileSessionTabsResult | null {
    const owner = this.owners.ownerOf(clientNavigationId, worktreeId)
    return isTeammateTabList(owner)
      ? this.teammateFrames.frame(
          tabListOfPty({ worktreeId, holder: owner }),
          includeAgentSenders,
          project ? { clientNavigationId } : undefined
        )
      : null
  }

  /** The census a client reads, projected for it: a teammate's own Home list stands in for the
   *  host's there, empty or not. */
  projectCensus(
    frames: readonly RuntimeMobileSessionTabsResult[],
    clientNavigationId: string | undefined,
    includeAgentSenders?: boolean
  ): RuntimeMobileSessionTabsResult[] {
    const own = this.ownListsOf(clientNavigationId)
    // No one reads a teammate's own workspace as it is; theirs stands in for the owner's Home.
    return [
      ...frames
        .filter(
          (frame) =>
            windowOwns(frame.worktree) && !own.some((list) => list.worktreeId === frame.worktree)
        )
        .map((frame) => this.host.projectForClient(frame, clientNavigationId)),
      ...own.map((list) =>
        this.teammateFrames.frame(
          tabListOfPty({ worktreeId: list.worktreeId, holder: list.person }),
          includeAgentSenders,
          { clientNavigationId }
        )
      )
    ]
  }

  private ownListsOf(clientNavigationId: string | undefined): OwnList[] {
    const teammate = this.owners.teammateOf(clientNavigationId)
    const bot = teammate && this.host.getBots().find((entry) => entry.id === teammate.botId)
    const worktreeId = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
    return teammate && worktreeId ? [{ person: teammateTabListKey(teammate), worktreeId }] : []
  }

  /** The tab list a client reads in a workspace, before its own focus is applied, keyed as the host
   *  keeps it (a teammate's own workspace by its own key). */
  async readFor(
    worktreeId: string,
    clientNavigationId: string | undefined
  ): Promise<RuntimeMobileSessionTabsResult> {
    const owner = this.owners.ownerOf(clientNavigationId, worktreeId)
    // A teammate's own workspace as the host keeps it: picks and navigation apply to it there.
    return isTeammateTabList(owner)
      ? this.teammateFrames.snapshot(tabListOfPty({ worktreeId, holder: owner }), false)
      : await this.host.getHostTabs(worktreeId, undefined, {
          includeAgentSenders: false
        })
  }

  /** The list a read of `person`'s tabs names (`viewedTabListOf`), as it is: no device's pick laid
   *  over it, so a watcher reads no one's focus and changes nothing by reading. */
  async readViewed(
    worktreeSelector: string,
    person: TabListPerson,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{ list: SessionTabListName; frame: RuntimeMobileSessionTabsResult }> {
    const worktreeId =
      this.host.explicitWorktreeId(worktreeSelector) ??
      (await this.host.resolveWorkspace(worktreeSelector)).id
    const list = viewedTabListOf(worktreeId, person, this.host.getBots())
    if (list === null) {
      throw new Error('unknown_tab_list_person')
    }
    return {
      list,
      frame: isTeammateTabList(list)
        ? this.teammateFrames.frame(
            tabListOfPty({ worktreeId, holder: list }),
            options?.includeAgentSenders
          )
        : await this.host.listTabs(worktreeSelector, undefined, options)
    }
  }
}
