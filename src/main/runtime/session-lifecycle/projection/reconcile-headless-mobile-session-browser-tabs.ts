import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as BrowserOwnership } from '../../session-tabs/restoration/mobile-session-publication-preservation'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as MobileSessionProjection } from './prune-mobile-session-tab-group-layout'
import type { OrcaRuntimeWithCloseStructuredAgentSessionTab as StructuredSessionClose } from '../../session-tabs/chat/structured-session-tab-close'
import type { OrcaRuntimeWithPerformMobileSessionPtyRecordsRefresh as MobileSessionRefresh } from './perform-mobile-session-pty-records-refresh'
import type { RuntimeWorkspaceCatalog as WorkspaceCatalog } from '../../workspaces/catalog/workspace-catalog'
import type { OrcaRuntimeWithResolveMobileSessionTerminalCommand as MobileTerminalStartup } from '../../terminal/launch/mobile-terminal-startup'
import type { OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal as OwnedMobileTerminalCreate } from '../../terminal/launch/mobile-terminal-owned-create'
import { OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession } from '../../session-tabs/restoration/mobile-session-hydration'
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { headlessBrowserTabsUnchanged } from './mobile-session-browser-equality'
import { withReconciledBrowserTabs } from './mobile-session-browser-group-projection'
import { normalizeMobileSessionTabSelection } from '../../session-tabs/layout/mobile-session-tab-selection'
import {
  parseAppSshPtyId,
  toComparableRelaySshPtyId
} from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { RuntimeOwnedPtyCandidateCache } from './runtime-owned-pty-candidate-cache'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { SSH_PANE_RECOVERY_GRACE_MS } from '../../terminal/recovery/ssh-pane-recovery-window'
import { findTerminalTabIdForLeaf } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import { isServeMintedPtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import {
  collectRecentExpiredSshLeaseTabIdsForWorktree,
  EMPTY_EXPIRED_LEASE_TAB_IDS,
  indexRecentExpiredSshLeaseTabIdsByWorktree,
  isRecentExpiredSshLease,
  type SshRemotePtyLeaseRecord
} from './expired-ssh-lease-index'

export abstract class OrcaRuntimeWithReconcileHeadlessMobileSessionBrowserTabs extends OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession {
  protected abstract getAcceptedRendererIdentityKeysForMobileSessionSnapshot(
    ...args: Parameters<BrowserOwnership['getAcceptedRendererIdentityKeysForMobileSessionSnapshot']>
  ): ReturnType<BrowserOwnership['getAcceptedRendererIdentityKeysForMobileSessionSnapshot']>
  protected abstract isRendererOwnedMobileBrowserTab(
    ...args: Parameters<BrowserOwnership['isRendererOwnedMobileBrowserTab']>
  ): ReturnType<BrowserOwnership['isRendererOwnedMobileBrowserTab']>
  protected abstract findPtyForMobileTerminalTab(
    ...args: Parameters<MobileSessionProjection['findPtyForMobileTerminalTab']>
  ): ReturnType<MobileSessionProjection['findPtyForMobileTerminalTab']>
  protected abstract getMobileSessionTerminalRetirementProof(
    ...args: Parameters<StructuredSessionClose['getMobileSessionTerminalRetirementProof']>
  ): ReturnType<StructuredSessionClose['getMobileSessionTerminalRetirementProof']>
  protected abstract performMobileSessionPtyRecordsRefresh(
    ...args: Parameters<MobileSessionRefresh['performMobileSessionPtyRecordsRefresh']>
  ): ReturnType<MobileSessionRefresh['performMobileSessionPtyRecordsRefresh']>
  protected abstract listResolvedWorktrees(
    ...args: Parameters<WorkspaceCatalog['listResolvedWorktrees']>
  ): ReturnType<WorkspaceCatalog['listResolvedWorktrees']>
  protected abstract listKnownResolvedWorktreesForExplicitTarget(
    ...args: Parameters<WorkspaceCatalog['listKnownResolvedWorktreesForExplicitTarget']>
  ): ReturnType<WorkspaceCatalog['listKnownResolvedWorktreesForExplicitTarget']>
  protected abstract resolveMobileSessionTerminalCommand(
    ...args: Parameters<MobileTerminalStartup['resolveMobileSessionTerminalCommand']>
  ): ReturnType<MobileTerminalStartup['resolveMobileSessionTerminalCommand']>
  protected abstract createRuntimeOwnedMobileSessionTerminal(
    ...args: Parameters<OwnedMobileTerminalCreate['createRuntimeOwnedMobileSessionTerminal']>
  ): ReturnType<OwnedMobileTerminalCreate['createRuntimeOwnedMobileSessionTerminal']>

  // Refresh browser rows/order from the live bridge without rebuilding stable terminal state.
  protected reconcileHeadlessMobileSessionBrowserTabs(
    worktreeId: string,
    existing: RuntimeMobileSessionTabsSnapshot
  ): void {
    const existingBrowserTabs = existing.tabs.filter(
      (tab): tab is RuntimeMobileSessionBrowserTab => tab.type === 'browser'
    )
    if (this.offscreenBrowserBackend) {
      return this.reconcileOffscreenOwnedMobileSessionBrowserTabs(
        worktreeId,
        existing,
        existingBrowserTabs
      )
    }
    const publishedBrowserTabs = this.buildHeadlessMobileSessionBrowserTabs(worktreeId)
    // An attached renderer owns its browser rows; the client-page registry cannot retire them.
    const rendererBrowserTabs =
      windowOwns(worktreeId) && this.hasAuthoritativeWindow()
        ? existingBrowserTabs.filter((tab) => tab.placement?.kind !== 'client')
        : []
    // Deduplicate overlapping sources by id; newly built rows replace retained rows.
    const liveById = new Map(
      [...rendererBrowserTabs, ...publishedBrowserTabs].map((tab) => [tab.id, tab])
    )
    // Preserve snapshot order so index-based equality does not republish a pure reordering.
    const retainedInOrder = existingBrowserTabs.flatMap((tab) => {
      const live = liveById.get(tab.id)
      return live && liveById.delete(tab.id) ? [live] : []
    })
    const liveBrowserTabs = [...retainedInOrder, ...liveById.values()]
    const liveIds = liveBrowserTabs.map((tab) => tab.id)
    const existingBrowserIds = existingBrowserTabs.map((tab) => tab.id)
    const nonBrowserTabs = existing.tabs.filter((tab) => tab.type !== 'browser')
    // A row's isActive is the list's selection, not the page's: a re-read that changes nothing else
    // stores nothing, so no read supersedes a frame already queued.
    const selected = normalizeMobileSessionTabSelection({
      ...existing,
      tabs: [...nonBrowserTabs, ...liveBrowserTabs]
    }).tabs.filter((tab): tab is RuntimeMobileSessionBrowserTab => tab.type === 'browser')
    if (headlessBrowserTabsUnchanged(selected, existingBrowserTabs)) {
      return
    }
    const nextTabs: RuntimeMobileSessionSnapshotTab[] = [...nonBrowserTabs, ...liveBrowserTabs]
    this.storeMobileSessionSnapshot(
      worktreeId,
      withReconciledBrowserTabs(existing, nextTabs, liveIds, new Set(existingBrowserIds))
    )
  }

  // Why: offscreen live pages replace only headless-owned rows; unmounted renderer tabs stay.
  protected reconcileOffscreenOwnedMobileSessionBrowserTabs(
    worktreeId: string,
    existing: RuntimeMobileSessionTabsSnapshot,
    existingBrowserTabs: RuntimeMobileSessionBrowserTab[]
  ): void {
    // An attached renderer's unaccepted epoch cannot acquire offscreen rows.
    if (
      windowOwns(worktreeId) &&
      this.hasAuthoritativeWindow() &&
      !this.isHeadlessBuiltMobileSessionPublicationBase(existing.publicationEpoch) &&
      !this.getAcceptedRendererIdentityKeysForMobileSessionSnapshot(existing)
    ) {
      return
    }
    const existingHeadlessBrowserTabs = existingBrowserTabs.filter(
      (tab) => !this.isRendererOwnedMobileBrowserTab(existing, tab)
    )
    const builtById = new Map(
      this.buildHeadlessMobileSessionBrowserTabs(worktreeId).map((tab) => [tab.id, tab])
    )
    // Preserve snapshot order so index-based equality does not republish a pure reordering.
    const retainedInOrder = existingHeadlessBrowserTabs.flatMap((tab) => {
      const live = builtById.get(tab.id)
      return live && builtById.delete(tab.id) ? [live] : []
    })
    const liveBrowserTabs = [...retainedInOrder, ...builtById.values()]
    const existingHeadlessBrowserIds = new Set(
      existingHeadlessBrowserTabs.flatMap((tab) => [tab.id, tab.browserWorkspaceId])
    )
    if (headlessBrowserTabsUnchanged(liveBrowserTabs, existingHeadlessBrowserTabs)) {
      return
    }
    const liveIds = liveBrowserTabs.map((tab) => tab.id)
    const liveIdSet = new Set(liveIds)
    // Newly built rows replace a retained row with the same id.
    const retainedTabs = existing.tabs.filter(
      (tab) =>
        tab.type !== 'browser' ||
        (!existingHeadlessBrowserIds.has(tab.id) && !liveIdSet.has(tab.id))
    )
    const nextTabs: RuntimeMobileSessionSnapshotTab[] = [...retainedTabs, ...liveBrowserTabs]
    this.storeMobileSessionSnapshot(
      worktreeId,
      withReconciledBrowserTabs(existing, nextTabs, liveIds, existingHeadlessBrowserIds)
    )
  }

  protected isServeOwnedPtyId(ptyId: string | null | undefined): boolean {
    return typeof ptyId === 'string' && isServeMintedPtySessionId(ptyId)
  }

  protected isSshOwnedPtyId(ptyId: string | null | undefined): boolean {
    return typeof ptyId === 'string' && parseAppSshPtyId(ptyId) !== null
  }

  private readonly runtimeOwnedPtyCandidateCache = new RuntimeOwnedPtyCandidateCache()

  protected workspaceSessionHasRuntimeOwnedPtyCandidate(session: WorkspaceSessionState): boolean {
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      return this.runtimeOwnedPtyCandidateCache.hasCandidate(
        session,
        (ptyId) => this.isServeOrSshOwnedPtyId(ptyId),
        () => this.collectRecentExpiredSshLeaseTabIdsByWorktree()
      )
    }
    let expiredLeaseTabIdsByWorktree:
      | ReadonlyMap<string, ReadonlySet<string | undefined>>
      | undefined
    const getExpired = () =>
      (expiredLeaseTabIdsByWorktree ??= this.collectRecentExpiredSshLeaseTabIdsByWorktree())
    return Object.entries(session.tabsByWorktree ?? {}).some(([worktreeId, tabs]) =>
      this.workspaceSessionWorktreeHasRuntimeOwnedPtyCandidate(
        session,
        worktreeId,
        tabs,
        getExpired
      )
    )
  }

  protected workspaceSessionWorktreeHasRuntimeOwnedPtyCandidate(
    session: WorkspaceSessionState,
    worktreeId: string,
    tabs: WorkspaceSessionState['tabsByWorktree'][string],
    expiredLeaseTabIdsByWorktree?:
      | ReadonlyMap<string, ReadonlySet<string | undefined>>
      | (() => ReadonlyMap<string, ReadonlySet<string | undefined>>)
  ): boolean {
    let recoverableTabIds: ReadonlySet<string | undefined> | undefined
    return tabs.some((tab) => {
      if (this.isServeOrSshOwnedPtyId(tab.ptyId)) {
        return true
      }
      const leafPtyIds = session.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId
      if (
        leafPtyIds &&
        Object.values(leafPtyIds).some((ptyId) => this.isServeOrSshOwnedPtyId(ptyId))
      ) {
        return true
      }
      // Why: expiry keeps pane coordinates so paired viewers can request a fresh shell.
      if (!recoverableTabIds) {
        const map =
          typeof expiredLeaseTabIdsByWorktree === 'function'
            ? expiredLeaseTabIdsByWorktree()
            : expiredLeaseTabIdsByWorktree
        recoverableTabIds = map
          ? (map.get(worktreeId) ?? EMPTY_EXPIRED_LEASE_TAB_IDS)
          : this.collectRecentExpiredSshLeaseTabIds(worktreeId)
      }
      return recoverableTabIds.has(tab.id)
    })
  }

  /** Resolve the leaf's current tab, not a lease's frozen pre-detach tabId, or recovery may duplicate/miss a moved pane. Read both host/local partitions for legacy SSH reattach records. */
  protected findCurrentTerminalTabIdForLeaf(targetId: string, leafId: string): string | undefined {
    for (const leaf of this.leaves.values()) {
      if (leaf.leafId === leafId) {
        return leaf.tabId
      }
    }
    for (const pty of this.ptysById.values()) {
      const parsed = parsePaneKey(this.paneOfPty(pty).paneKey ?? '')
      if (parsed?.leafId === leafId) {
        return parsed.tabId
      }
    }
    return (
      findTerminalTabIdForLeaf(this.store?.getWorkspaceSession?.(), leafId) ??
      findTerminalTabIdForLeaf(
        this.store?.getWorkspaceSession?.(toSshExecutionHostId(targetId)),
        leafId
      )
    )
  }

  /**
   * Leaf is the pane's identity; the frozen tabId is only trustworthy while nothing else can say
   * where the leaf actually lives.
   */
  private resolveExpiredSshLeaseTabId(lease: SshRemotePtyLeaseRecord): string | undefined {
    return (
      (lease.leafId
        ? this.findCurrentTerminalTabIdForLeaf(lease.targetId, lease.leafId)
        : undefined) ?? lease.tabId
    )
  }

  /** Index all recent eligible expired leases by worktree in one sweep so multi-worktree scans avoid O(W × L). */
  protected collectRecentExpiredSshLeaseTabIdsByWorktree(): ReadonlyMap<
    string,
    ReadonlySet<string | undefined>
  > {
    return indexRecentExpiredSshLeaseTabIdsByWorktree(
      this.store?.getSshRemotePtyLeases?.(),
      Date.now(),
      SSH_PANE_RECOVERY_GRACE_MS,
      (lease) => this.resolveExpiredSshLeaseTabId(lease)
    )
  }

  /** The tabs a recent eligible expired lease still names for one worktree. */
  protected collectRecentExpiredSshLeaseTabIds(
    worktreeId: string
  ): ReadonlySet<string | undefined> {
    return collectRecentExpiredSshLeaseTabIdsForWorktree(
      this.store?.getSshRemotePtyLeases?.(),
      worktreeId,
      Date.now(),
      SSH_PANE_RECOVERY_GRACE_MS,
      (lease) => this.resolveExpiredSshLeaseTabId(lease)
    )
  }

  protected getRecentExpiredSshLease(
    worktreeId: string,
    tabId: string,
    leafId: string | undefined,
    ptyId?: string
  ): SshRemotePtyLeaseRecord | null {
    const now = Date.now()
    return (
      this.store?.getSshRemotePtyLeases?.().find(
        (lease) =>
          lease.worktreeId === worktreeId &&
          isRecentExpiredSshLease(lease, now, SSH_PANE_RECOVERY_GRACE_MS) &&
          this.resolveExpiredSshLeaseTabId(lease) === tabId &&
          // Compare normalized ids: leases store relay form while callers supply ssh:<target>@@<pty> app form.
          (ptyId === undefined ||
            lease.ptyId === toComparableRelaySshPtyId(lease.targetId, ptyId)) &&
          (leafId === undefined || lease.leafId === undefined || lease.leafId === leafId)
      ) ?? null
    )
  }

  protected hasRecentExpiredSshLeasePane(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    return this.getRecentExpiredSshLease(worktreeId, tab.parentTabId, tab.leafId) !== null
  }

  // Serve/SSH ids prove runtime ownership even with renderer views; ordinary daemon @@ ids also name renderer-owned terminals and require graph membership.
  protected isServeOrSshOwnedPtyId(ptyId: string | null | undefined): boolean {
    return this.isServeOwnedPtyId(ptyId) || this.isSshOwnedPtyId(ptyId)
  }

  protected hasServeOrSshOwnedBinding(tab: RuntimeMobileSessionTerminalTab): boolean {
    return (
      this.isServeOrSshOwnedPtyId(tab.ptyId) ||
      Object.values(tab.parentLayout?.ptyIdsByLeafId ?? {}).some((ptyId) =>
        this.isServeOrSshOwnedPtyId(ptyId)
      )
    )
  }
}
