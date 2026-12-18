import type { RuntimeHeadlessTabProperties as HeadlessTabPropertiesMethods } from '../layout/headless-tab-properties'
import type { RuntimeHeadlessTabGroups as HeadlessTabGroupsMethods } from '../layout/headless-tab-group-moves'
import type { RuntimeHeadlessTerminalTabTitles as PersistHeadlessTerminalTitleMethods } from '../publication/headless-terminal-tab-titles'
import { OrcaRuntimeWithMainLayoutTabMoves } from '../layout/main-layout-session-tab-move'
import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { prepareHeadlessTerminalClose } from '../../session-lifecycle/close/closed-tab-terminal'
import { retireMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import { paneTitlesForDesktopWindow } from '../publication/desktop-pane-title-forwarding'
import { appendRetiredTerminalSurfaceProofs } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { RuntimeTerminalRename } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { windowOwns } from '../person/person-workspace-target'

export abstract class OrcaRuntimeWithCloseHeadlessMobileTerminalTab extends OrcaRuntimeWithMainLayoutTabMoves {
  protected abstract applyHeadlessTerminalPaneLayoutToSnapshot(
    ...args: Parameters<HeadlessTabPropertiesMethods['applyHeadlessTerminalPaneLayoutToSnapshot']>
  ): ReturnType<HeadlessTabPropertiesMethods['applyHeadlessTerminalPaneLayoutToSnapshot']>

  protected abstract moveHeadlessMobileSessionTab(
    ...args: Parameters<HeadlessTabGroupsMethods['moveHeadlessMobileSessionTab']>
  ): ReturnType<HeadlessTabGroupsMethods['moveHeadlessMobileSessionTab']>

  protected abstract requireGroupedMobileSessionMoveTarget(
    ...args: Parameters<HeadlessTabGroupsMethods['requireGroupedMobileSessionMoveTarget']>
  ): ReturnType<HeadlessTabGroupsMethods['requireGroupedMobileSessionMoveTarget']>

  protected abstract normalizeMobileSessionTabOrder(
    ...args: Parameters<PersistHeadlessTerminalTitleMethods['normalizeMobileSessionTabOrder']>
  ): ReturnType<PersistHeadlessTerminalTitleMethods['normalizeMobileSessionTabOrder']>

  protected abstract persistHeadlessTerminalPaneLayout(
    ...args: Parameters<HeadlessTabPropertiesMethods['persistHeadlessTerminalPaneLayout']>
  ): ReturnType<HeadlessTabPropertiesMethods['persistHeadlessTerminalPaneLayout']>

  protected abstract getPtyIdsForExplicitTabClose(worktreeId: string, tabId: string): string[]

  abstract renameTerminal(handle: string, title: string | null): Promise<RuntimeTerminalRename>

  protected async closeHeadlessMobileTerminalTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionTerminalTab,
    options: {
      allowMissingPersistedTab?: boolean
      killPtys?: boolean
      authorizedPty?: RuntimePtyWorktreeRecord
      force?: boolean
      reason?: RuntimeSessionTabCloseReason
    } = {}
  ): Promise<boolean> {
    const closedParentTabId = tab.parentTabId
    const retirementProofs = snapshot.tabs.flatMap((candidate) => {
      if (candidate.type !== 'terminal' || candidate.parentTabId !== closedParentTabId) {
        return []
      }
      const proof = this.getMobileSessionTerminalRetirementProof(
        worktreeId,
        candidate,
        options.authorizedPty
      )
      return proof ? [proof] : []
    })
    const acknowledgeRetirement = this.captureTerminalTabRetirement(worktreeId, closedParentTabId)
    const { hasPersistedTab } = acknowledgeRetirement()
    const unchanged = () => acknowledgeRetirement().matches
    const plan =
      options.killPtys === false
        ? null
        : prepareHeadlessTerminalClose({
            worktreeId,
            tabId: closedParentTabId,
            force: options.force,
            authorizedPty: options.authorizedPty,
            snapshot,
            latest: () => this.mobileSessionTabsByWorktree.get(worktreeId),
            sessions: () =>
              this.store
                ? this.getWorkspaceSessionHostIdsForTab(worktreeId, closedParentTabId).flatMap(
                    (id) => this.store?.getWorkspaceSession?.(id) ?? []
                  )
                : [],
            find: this.liveTerminalsOfClosedTab(worktreeId),
            unchanged
          })
    const ownerMatches = plan?.current ?? unchanged
    if ((plan && !(await plan.stopLocal(this.ptyController))) || !ownerMatches()) {
      return false
    }
    let projectedPtyIds: string[]
    try {
      projectedPtyIds = await this.closeTerminalSurface(
        worktreeId,
        { kind: 'tab', tabId: closedParentTabId },
        {
          allowMissing: options.allowMissingPersistedTab || (!!plan && hasPersistedTab),
          force: options.force,
          reason: options.reason,
          ownerMatches
        }
      )
    } catch (error) {
      if (error instanceof Error && error.message === 'terminal_pane_owner_changed') {
        return false
      }
      throw error
    }
    if (!ownerMatches()) {
      return false
    }
    // Renderer frames may add other tabs while the durable close is in flight.
    snapshot = this.mobileSessionTabsByWorktree.get(worktreeId) ?? snapshot
    this.clearRuntimeSessionOwnershipForMobileTab(worktreeId, snapshot, closedParentTabId)
    if (options.authorizedPty) {
      options.authorizedPty.runtimeSessionOwned = false
      this.setPairedRendererSessionOwnership(options.authorizedPty.ptyId, false)
    }
    // Detached SSH leases still need a durable tombstone even when no provider is connected.
    for (const ptyId of plan?.ssh(projectedPtyIds) ?? []) {
      this.ptyController?.kill(ptyId)
    }
    const nextTabs = snapshot.tabs.filter(
      (candidate) => candidate.type !== 'terminal' || candidate.parentTabId !== closedParentTabId
    )
    // Close is no handover: retain the publisher epoch or clients fence the renderer's next frame.
    const nextSnapshot = retireMobileSessionTabSelection(
      {
        ...snapshot,
        snapshotVersion: snapshot.snapshotVersion + 1,
        ...(retirementProofs.length > 0
          ? {
              retiredTerminalSurfaces: appendRetiredTerminalSurfaceProofs(
                snapshot.retiredTerminalSurfaces,
                retirementProofs
              )
            }
          : {})
      },
      nextTabs,
      new Set([
        closedParentTabId,
        ...snapshot.tabs
          .filter((tab) => tab.type === 'terminal' && tab.parentTabId === closedParentTabId)
          .map((tab) => tab.id)
      ])
    )
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return true
  }

  async moveMobileSessionTab(
    worktreeSelector: string,
    move: RuntimeMobileSessionTabMove
  ): Promise<RuntimeMobileSessionTabMoveResult> {
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    const worktreeId =
      explicitWorktreeId ?? (await this.resolveWorkspaceSelector(worktreeSelector)).id
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      throw new Error('tab_not_found')
    }
    const movedInMain = await this.moveTabInMainLayout(worktreeId, snapshot, move)
    if (movedInMain) {
      return movedInMain
    }
    if (!windowOwns(worktreeId) || !this.notifier?.moveSessionTab) {
      return this.moveHeadlessMobileSessionTab(worktreeId, snapshot, move)
    }
    const { hostTabId, targetGroup } = this.requireGroupedMobileSessionMoveTarget(snapshot, move)

    // Clients address panes as tab::leaf; desktop groups use the outer tab id.
    if (move.kind === 'reorder') {
      const tabOrder = this.normalizeMobileSessionTabOrder(snapshot, targetGroup, move.tabOrder)
      if (!tabOrder.includes(hostTabId)) {
        throw new Error('invalid_tab_order')
      }
      this.notifier.moveSessionTab(worktreeId, {
        ...move,
        tabId: hostTabId,
        tabOrder
      })
      return { moved: true }
    }
    this.notifier.moveSessionTab(worktreeId, {
      ...move,
      tabId: hostTabId
    })
    return { moved: true }
  }

  // Persist client geometry/expand/titles to prevent snapshot reverts; preserve host-owned PTY bindings and active leaf.
  async updateMobileSessionPaneLayout(
    worktreeSelector: string,
    args: {
      tabId: string
      root: TerminalPaneLayoutNode | null
      expandedLeafId: string | null
      chatLeafId?: string | null
      titlesByLeafId?: Record<string, string>
      renamedLeafIds?: string[]
    }
  ): Promise<{ updated: true }> {
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    const worktreeId =
      explicitWorktreeId ?? (await this.resolveWorkspaceSelector(worktreeSelector)).id
    // Resolve legacy raw ids to the host tab id, matching tab-prop persistence.
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const hostTabId = snapshot
      ? (this.resolveMobileSessionHostTabId(snapshot, args.tabId) ?? args.tabId)
      : args.tabId
    // Main owns pane renames; pass only geometry onward.

    args = await this.nameMainPanes(worktreeId, hostTabId, args)

    // Attached renderers own geometry; forward only explicitly renamed panes so stale resent maps cannot overwrite host names.
    if (windowOwns(worktreeId) && this.hasAuthoritativeWindow()) {
      // Why: only panes the client says it renamed; a resent map may predate the host's names.
      const renamed = new Set(args.renamedLeafIds)
      if (args.titlesByLeafId && renamed.size > 0 && this.notifier?.setPaneTitle) {
        const tab = this.getWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree[
          worktreeId
        ]?.find((candidate) => candidate.id === hostTabId)
        const { titlesByLeafId, root } = args
        const forwarded = paneTitlesForDesktopWindow({ root, titlesByLeafId, tab })
        for (const { leafId, title } of forwarded.filter(({ leafId }) => renamed.has(leafId))) {
          // A failed send must fail the call, so the client retries rather than dropping it.
          if (!this.notifier.setPaneTitle(hostTabId, leafId, title, worktreeId)) {
            throw new Error('runtime_unavailable')
          }
        }
      }
      return { updated: true }
    }
    const resolvedArgs = { ...args, tabId: hostTabId }
    const acceptedLayout = this.persistHeadlessTerminalPaneLayout(worktreeId, resolvedArgs)
    if (acceptedLayout) {
      this.applyHeadlessTerminalPaneLayoutToSnapshot(worktreeId, {
        tabId: hostTabId,
        root: acceptedLayout.root,
        expandedLeafId: acceptedLayout.expandedLeafId,
        chatLeafId: acceptedLayout.chatLeafId ?? null,
        ...(acceptedLayout.titlesByLeafId ? { titlesByLeafId: acceptedLayout.titlesByLeafId } : {})
      })
    }
    return { updated: true }
  }
}
