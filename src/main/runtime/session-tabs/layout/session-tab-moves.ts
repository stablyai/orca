import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { windowOwns } from '../person/person-workspace-target'
import type { SessionTabEditsDeps } from '../session-tab-edits-contract'
import type { HeadlessTabMoves } from './headless-tab-group-moves'
import type { RuntimeMobileSessionTabOrder } from './mobile-session-tab-order'

/** A client's move of a tab: main's layout takes it, else the window that shows it, else main's saved tabs. */
export class SessionTabMoves {
  constructor(
    private readonly deps: Pick<SessionTabEditsDeps, 'window' | 'catalog' | 'tabs'>,
    private readonly headlessMoves: HeadlessTabMoves,
    private readonly tabOrder: RuntimeMobileSessionTabOrder
  ) {}

  async move(
    worktreeSelector: string,
    move: RuntimeMobileSessionTabMove
  ): Promise<RuntimeMobileSessionTabMoveResult> {
    const { window, catalog, tabs } = this.deps
    const worktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await catalog.resolveWorkspaceSelector(worktreeSelector)).id
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      throw new Error('tab_not_found')
    }
    const movedInMain = await tabs.mainLayoutTabMoves.move(worktreeId, snapshot, move)
    if (movedInMain) {
      return movedInMain
    }
    if (!windowOwns(worktreeId) || !window.notifier?.moveSessionTab) {
      return this.headlessMoves.move(worktreeId, snapshot, move)
    }
    // Clients address panes as tab::leaf; desktop groups use the outer tab id.
    const { hostTabId: tabId, targetGroup } = this.headlessMoves.requireGroupedTarget(
      snapshot,
      move
    )
    if (move.kind !== 'reorder') {
      window.notifier.moveSessionTab(worktreeId, { ...move, tabId })
      return { moved: true }
    }
    const tabOrder = this.tabOrder.normalize(snapshot, targetGroup, move.tabOrder)
    if (!tabOrder.includes(tabId)) {
      throw new Error('invalid_tab_order')
    }
    window.notifier.moveSessionTab(worktreeId, { ...move, tabId, tabOrder })
    return { moved: true }
  }
}
