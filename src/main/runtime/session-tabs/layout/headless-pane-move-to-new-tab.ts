import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { SavedHeadlessTabs } from './saved-headless-tabs'
import { withSelectedTabs } from './headless-tab-group-selection'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidHostTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import {
  isTerminalLeafMoveRequest,
  type TerminalLeafMoveRequest,
  type TerminalLeafMoveResult
} from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import { windowOwns } from '../person/person-workspace-target'

/** Where the client dropped the new tab, in the host's group ids. */
export type MovedPanePlacement = { targetGroupId: string; index?: number }

export type HeadlessPaneMovesHost = {
  explicitWorktreeId(worktreeSelector: string): string | null
  resolveWorktreeId(worktreeSelector: string): Promise<string>
  hasAuthoritativeWindow(): boolean
  hydrateTabs(worktreeId: string, options?: { force?: boolean }): void
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  notifyTabsChanged(worktreeId: string): void
  livePtyIdOfPane(paneKey: string): string | null
  /** Records the surface the saved layout now gives the PTY. */
  recordPtySurface(ptyId: string): void
}

export function livePtyIdOfPane(
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  paneKeyOf: (pty: RuntimePtyWorktreeRecord) => string | null,
  paneKey: string
): string | null {
  let livePtyId: string | null = null
  for (const pty of ptysById.values()) {
    if (pty.connected && paneKeyOf(pty) === paneKey) {
      livePtyId = pty.ptyId
    }
  }
  return livePtyId
}

/** Moves a pane into its own tab on a host whose layout no window owns. */
export class HeadlessPaneMoves {
  constructor(
    private readonly savedTabs: SavedHeadlessTabs,
    private readonly host: HeadlessPaneMovesHost
  ) {}

  // Why: a client's pane-to-new-tab move must reach the host session or the next snapshot rebuilds
  // the old tab. A window-owned host keeps its layout in the renderer, so its window makes the move.
  async toNewTab(
    worktreeSelector: string,
    args: { sourceTabId: string; targetTabId: string; leafId: string },
    commit: (move: TerminalLeafMoveRequest) => Promise<TerminalLeafMoveResult>,
    placement?: MovedPanePlacement
  ): Promise<TerminalLeafMoveResult> {
    const worktreeId =
      this.host.explicitWorktreeId(worktreeSelector) ??
      (await this.host.resolveWorktreeId(worktreeSelector))
    if (windowOwns(worktreeId) && this.host.hasAuthoritativeWindow()) {
      // The relay hands the move to a window that owns the layout. Where main owns
      // it, the window's move goes back through main and cannot keep the client's tab id.

      return { status: 'not_held' }
    }
    this.host.hydrateTabs(worktreeId)
    // Why: the client's pty id mirrors a host handle, so the host names its own live pty; an SSH
    // respawn can leave an old id in one session copy. Headless cleanup can't retire an emptied source.
    const sourcePaneKey = makePaneKey(args.sourceTabId, args.leafId)
    const livePtyId = this.host.livePtyIdOfPane(sourcePaneKey)
    const move = { ...args, worktreeId, ptyId: livePtyId, keepsSourcePane: true as const }
    if (!isValidHostTerminalTabId(move.targetTabId) || !isTerminalLeafMoveRequest(move)) {
      return { status: 'refused', reason: 'invalid_request' }
    }
    const result = await commit(move)
    if (result.status === 'moved') {
      // The order the user sees now, with any reorder made meanwhile; the rebuild below puts
      // terminals ahead of editors and pages.
      const groupsBefore = this.host.getSnapshot(worktreeId)?.tabGroups ?? []
      // The live PTY follows its pane, or tab-scoped reads and actions still find it in the source.
      if (result.ptyId) {
        this.host.recordPtySurface(result.ptyId)
      }
      this.host.hydrateTabs(worktreeId, { force: true })
      this.placeMovedPaneTab(worktreeId, move, groupsBefore, placement)
      this.host.notifyTabsChanged(worktreeId)
    }
    return result
  }

  /**
   * Puts the committed tab where the client dropped it, selected. The groups hold the tabs the host
   * holds now, ordered as the user had them before the commit (a rebuild puts terminals first); a tab
   * opened meanwhile goes after them. Without a drop position the tab goes last in its source's group.
   */
  private placeMovedPaneTab(
    worktreeId: string,
    move: { sourceTabId: string; targetTabId: string },
    groupsBefore: readonly RuntimeMobileSessionTabGroup[],
    placement: MovedPanePlacement | undefined
  ): void {
    const snapshot = this.host.getSnapshot(worktreeId)
    // Why: a rebuild names a lone group with the default id; it is still the group the user had.
    const keepsLoneGroup = snapshot?.tabGroups?.length === 1 && groupsBefore.length === 1
    const rebuilt =
      keepsLoneGroup && snapshot?.tabGroups?.[0]
        ? [{ ...snapshot.tabGroups[0], id: groupsBefore[0]!.id }]
        : (snapshot?.tabGroups ?? [])
    const tabId = move.targetTabId
    const target =
      rebuilt.find((group) => group.id === placement?.targetGroupId) ??
      rebuilt.find((group) => group.tabOrder.includes(move.sourceTabId)) ??
      rebuilt.find((group) => group.tabOrder.includes(tabId))
    if (!snapshot || !target) {
      return
    }
    const ordered = rebuilt.map((group) => {
      const before = groupsBefore.find((candidate) => candidate.id === group.id)?.tabOrder ?? []
      const rank = (id: string): number => {
        const at = before.indexOf(id)
        return at === -1 ? before.length : at
      }
      return {
        id: group.id,
        tabOrder: group.tabOrder.filter((id) => id !== tabId).toSorted((a, b) => rank(a) - rank(b))
      }
    })
    const index = target.id === placement?.targetGroupId ? placement.index : undefined
    const groups = withSelectedTabs(
      groupsBefore,
      ordered.map((group) => {
        if (group.id !== target.id) {
          return group
        }
        const tabOrder = [...group.tabOrder]
        tabOrder.splice(Math.max(0, Math.min(index ?? tabOrder.length, tabOrder.length)), 0, tabId)
        return { id: group.id, tabOrder }
      }),
      tabId
    )
    const layout =
      keepsLoneGroup || !snapshot.tabGroupLayout
        ? { type: 'leaf' as const, groupId: target.id }
        : snapshot.tabGroupLayout
    const surface = snapshot.tabs.find(
      (tab) => tab.type === 'terminal' && tab.parentTabId === tabId
    )
    this.savedTabs.setGroups(worktreeId, groups, layout)
    this.host.storeSnapshot(worktreeId, {
      ...snapshot,
      activeGroupId: target.id,
      ...(surface
        ? {
            activeTabId: surface.id,
            activeTabType: surface.type,
            tabs: snapshot.tabs.map((tab) => ({ ...tab, isActive: tab.id === surface.id }))
          }
        : {}),
      tabGroups: groups,
      tabGroupLayout: layout
    })
  }
}
