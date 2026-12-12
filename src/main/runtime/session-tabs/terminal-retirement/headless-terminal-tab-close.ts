import type { RuntimeHeadlessTabProperties as HeadlessTabPropertiesMethods } from '../layout/headless-tab-properties'
import type { RuntimeHeadlessTabGroups as HeadlessTabGroupsMethods } from '../layout/headless-tab-group-moves'
import type { RuntimeHeadlessTerminalTabTitles as PersistHeadlessTerminalTitleMethods } from '../publication/headless-terminal-tab-titles'
import { OrcaRuntimeWithMainLayoutTabMoves } from '../layout/main-layout-session-tab-move'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { retireMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import { paneTitlesForDesktopWindow } from '../publication/desktop-pane-title-forwarding'
import { appendRetiredTerminalSurfaceProofs } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { RuntimeTerminalRename } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { MobileSessionTabCloseOptions } from '../../session-lifecycle/close/mobile-session-tab-close-outcome'
import { windowOwns } from '../person/person-workspace-target'

export abstract class OrcaRuntimeWithCloseHeadlessMobileTerminalTab extends OrcaRuntimeWithMainLayoutTabMoves {
  protected abstract applyHeadlessTerminalPaneLayoutToSnapshot(
    ...args: Parameters<HeadlessTabPropertiesMethods['applyHeadlessTerminalPaneLayoutToSnapshot']>
  ): ReturnType<HeadlessTabPropertiesMethods['applyHeadlessTerminalPaneLayoutToSnapshot']>

  protected abstract moveHeadlessMobileSessionTab(
    ...args: Parameters<HeadlessTabGroupsMethods['moveHeadlessMobileSessionTab']>
  ): ReturnType<HeadlessTabGroupsMethods['moveHeadlessMobileSessionTab']>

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
      autoCloseSetup?: MobileSessionTabCloseOptions['autoCloseSetup']
    } = {}
  ): Promise<void> {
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
    const liveTerminalOf = this.liveTerminalsOfClosedTab(worktreeId, snapshot, closedParentTabId)
    const projectedPtyIds = await this.closeTerminalSurface(
      worktreeId,
      { kind: 'tab', tabId: closedParentTabId },
      {
        allowMissing: options.allowMissingPersistedTab,
        force: options.force,
        reason: options.reason,
        ...(options.autoCloseSetup
          ? {
              autoCloseSetup: {
                ...options.autoCloseSetup,
                hasOtherNonTerminalSurface: () =>
                  (this.mobileSessionTabsByWorktree.get(worktreeId)?.tabs ?? []).some(
                    (row) => row.type !== 'terminal' && row.id !== closedParentTabId
                  )
              }
            }
          : {})
      }
    )
    if (!acknowledgeRetirement().matches) {
      throw new Error('terminal_pane_owner_changed')
    }
    // Renderer frames may add other tabs while the durable close is in flight.
    snapshot = this.mobileSessionTabsByWorktree.get(worktreeId) ?? snapshot
    this.clearRuntimeSessionOwnershipForMobileTab(worktreeId, snapshot, closedParentTabId)
    if (options.authorizedPty) {
      options.authorizedPty.runtimeSessionOwned = false
      this.setPairedRendererSessionOwnership(options.authorizedPty.ptyId, false)
    }
    // Persisted local provider ids may be reused after restart; only dormant SSH relay ids remain exact stop authority.
    const ptyIdsToKill = new Set(projectedPtyIds.filter((ptyId) => parseAppSshPtyId(ptyId)))
    for (const candidate of snapshot.tabs) {
      if (candidate.type !== 'terminal' || candidate.parentTabId !== closedParentTabId) {
        continue
      }
      const authorizedPty =
        options.authorizedPty &&
        this.getMobileTerminalLeafPtyIds(candidate).includes(options.authorizedPty.ptyId)
          ? options.authorizedPty
          : null
      const livePty = liveTerminalOf(candidate) ?? authorizedPty
      const ptyId = livePty?.ptyId ?? candidate.ptyId
      const hasOtherOwner = snapshot.tabs.some(
        (other) =>
          other.type === 'terminal' &&
          other.parentTabId !== closedParentTabId &&
          other.ptyId === ptyId
      )
      if (ptyId && !hasOtherOwner && (livePty || parseAppSshPtyId(ptyId))) {
        // Include live serve bindings from the authoritative snapshot before their debounced durable write, or split close leaks processes.
        ptyIdsToKill.add(ptyId)
      }
    }
    if (options.killPtys !== false) {
      for (const ptyId of ptyIdsToKill) {
        this.ptyController?.kill(ptyId)
      }
    }
    const nextTabs = snapshot.tabs.filter((candidate) => {
      if (candidate.type !== 'terminal' || candidate.parentTabId !== closedParentTabId) {
        return true
      }
      return false
    })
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
    const hostTabId = this.resolveMobileSessionHostTabId(snapshot, move.tabId)
    if (!hostTabId) {
      throw new Error('tab_not_found')
    }
    const publicSnapshot = this.toMobileSessionTabsResult(snapshot)
    const targetGroup = publicSnapshot.tabGroups?.find((group) => group.id === move.targetGroupId)
    if (!targetGroup) {
      throw new Error('target_group_not_found')
    }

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
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      args = await this.nameMainPanes(worktreeId, hostTabId, args)
    }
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
