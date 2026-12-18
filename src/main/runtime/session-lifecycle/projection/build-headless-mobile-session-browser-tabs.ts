import { selectServerBrowserTabs } from './server-popup-browser-tabs'
import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import { runtimeBrowserEngineSessionTabs } from '../../browser/installation/runtime-browser-commands-factory'
import { buildRuntimeClientBrowserTabs } from './build-runtime-client-browser-tabs'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as BrowserOwnership } from '../../session-tabs/restoration/mobile-session-publication-preservation'
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { captureMobileTerminalPane } from '../close/stop-mobile-terminal-pane'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { holdAgentSessionInventory } from '../../session-tabs/inventory/structured-agent-session-inventory-hold'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  captureTerminalCloseRequest,
  type TerminalSurfaceCloseOptions,
  type RendererTerminalClose
} from '../../terminal/surface/terminal-surface-close'
import type {
  TerminalPaneCloseTarget,
  TerminalSurfaceCloseTarget
} from '../../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import { retireTerminalSurfacesFromSnapshot } from '../../terminal/surface/mobile-session-terminal-retirement'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import {
  indexPersistedBrowserTabProps,
  projectHeadlessEngineBrowserTabs,
  projectHeadlessServerBrowserTab
} from './headless-browser-tab-persisted-props'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { closeLeafOrTab } from '../../../persistence/terminal-topology/terminal-topology-commit'
import { RuntimeTerminalCloseIdentity } from '../../session-tabs/terminal-retirement/terminal-close-identity'
import { markAgentLaunchesClosedByUser } from '../../../agent-launch/agent-launch-pane-attachment'

export abstract class OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs extends RuntimeTerminalCloseIdentity {
  protected abstract getRendererOwnedBrowserPageIds(
    ...args: Parameters<BrowserOwnership['getRendererOwnedBrowserPageIds']>
  ): ReturnType<BrowserOwnership['getRendererOwnedBrowserPageIds']>
  // Offscreen browser pages live outside renderer graphs; expose session rows or snapshots prune them and close fails with tab_not_found.
  protected buildHeadlessMobileSessionBrowserTabs(
    worktreeId: string
  ): RuntimeMobileSessionBrowserTab[] {
    const backend = this.offscreenBrowserBackend
    const rendererPageIds = this.getRendererOwnedBrowserPageIds(worktreeId)
    // Saved tabs whose page starts on first use are listed as running ones are.
    const serverTabs = selectServerBrowserTabs(
      worktreeId,
      backend,
      this.agentBrowserBridge,
      (id) => this.serveBrowserTabs.listUnstarted(id),
      rendererPageIds
    )
    const session = serverTabs.length > 0 ? this.getWorkspaceSessionForWorktree(worktreeId) : null
    const persistedPropsByPageId = indexPersistedBrowserTabProps(session, worktreeId, serverTabs)
    const publishedServerTabs = serverTabs.map((tab) =>
      projectHeadlessServerBrowserTab(
        tab,
        this.agentBrowserBridge,
        persistedPropsByPageId.get(tab.browserPageId) ?? null
      )
    )
    const publishedEngineTabs =
      !backend && !this.hasAuthoritativeWindow()
        ? projectHeadlessEngineBrowserTabs(
            runtimeBrowserEngineSessionTabs(worktreeId),
            rendererPageIds,
            () => this.getWorkspaceSessionForWorktree(worktreeId),
            worktreeId
          )
        : []
    const publishedClientTabs = buildRuntimeClientBrowserTabs(
      getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId),
      getBrowserHostLeaseRegistry(this)
    )
    return [...publishedServerTabs, ...publishedEngineTabs, ...publishedClientTabs].map(
      redactBrowserMetadata
    )
  }

  protected getPersistedUnifiedSessionTabProps(
    worktreeId: string,
    tabId: string
  ): Pick<Tab, 'color' | 'isPinned'> | null {
    const tabs = this.getWorkspaceSessionForWorktree(worktreeId)?.unifiedTabs?.[worktreeId]
    const tab = tabs?.find((candidate) => candidate.id === tabId || candidate.entityId === tabId)
    return tab ? { color: tab.color, isPinned: tab.isPinned } : null
  }

  /** The desktop renderer's close intent: it already guarded, removed and killed; this only reports. */
  async closeTerminalSurfaceFromRenderer({ worktreeId, target, reason }: RendererTerminalClose) {
    const options = { allowMissing: true, force: true, closedByLayoutOwner: true, reason }
    await this.closeTerminalSurface(worktreeId, target, options)
  }

  protected abstract terminalCloseLeafIds(
    worktreeId: string,
    target: TerminalSurfaceCloseTarget
  ): string[]
  protected abstract retireClosedCoordinatorPanes(
    worktreeId: string,
    tabId: string,
    leafIds: readonly string[]
  ): void

  /** Persist the close in each owning partition before publishing the new layout. */
  protected async closeTerminalSurface(
    worktreeId: string,
    target: TerminalSurfaceCloseTarget,
    options: TerminalSurfaceCloseOptions = {}
  ): Promise<string[]> {
    const store = this.store
    if (!store?.getWorkspaceSession || !store.setWorkspaceSession || !store.runDurableMutation) {
      throw new Error('workspace_session_unavailable')
    }
    // Already-removed layout tabs have no newer owner to protect; refusing would strand them.
    const acknowledgeTabRetirement =
      target.kind === 'tab' && !options.closedByLayoutOwner
        ? this.captureTerminalTabRetirement(worktreeId, target.tabId)
        : null
    let ptyIdsToKill: string[] = []
    let refusal: Error | undefined
    const closingLeafIds = this.terminalCloseLeafIds(worktreeId, target)
    const hostIds = () => this.getWorkspaceSessionHostIdsForTab(worktreeId, target.tabId)
    const ownerMatches = () =>
      options.ownerMatches?.() !== false &&
      (!acknowledgeTabRetirement || acknowledgeTabRetirement().matches)
    try {
      refusal = await store.runDurableMutation(
        closeLeafOrTab({
          worktreeId,
          target,
          options,
          ...captureTerminalCloseRequest(
            worktreeId,
            target,
            hostIds(),
            { getWorkspaceSession: (hostId) => store.getWorkspaceSession!(hostId) },
            acknowledgeTabRetirement !== null
          ),
          ownerMatches,
          hostIds,
          getSession: (hostId) => store.getWorkspaceSession!(hostId),
          setSession: (session, hostId) => store.setWorkspaceSession!(session, hostId),
          onClosed: (closedPtyIds) => {
            ptyIdsToKill = closedPtyIds
          }
        })
      )
    } catch (error) {
      console.error('[runtime] failed to persist terminal close:', error)
    }
    if (refusal) {
      throw refusal
    }
    if (options.ownerMatches?.() === false) {
      throw new Error('terminal_pane_owner_changed')
    }
    this.retireClosedCoordinatorPanes(worktreeId, target.tabId, closingLeafIds)
    return ptyIdsToKill
  }

  /** Commit only this pane's membership removal, then notify the renderer; absent panes commit nothing and the tab is untouched. */
  protected async closeTerminalPane(
    worktreeId: string,
    target: TerminalPaneCloseTarget,
    ownerMatches?: () => boolean
  ): Promise<void> {
    // An explicit close (a phone's, the CLI's): a launch still starting or delivering there stops.
    markAgentLaunchesClosedByUser(worktreeId, target)
    try {
      await this.closeTerminalSurface(worktreeId, target, { allowMissing: true, ownerMatches })
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'workspace_session_unavailable') {
        throw error
      }
    }
    if (ownerMatches?.() === false) {
      throw new Error('terminal_pane_owner_changed')
    }
    // Exit may never arrive; leaf-addressed retirement and renderer exit handling are mutually idempotent.
    this.retireClosedTerminalLeafFromMobileSnapshot(worktreeId, target.tabId, target.leafId)
    this.windowNotifierFor(worktreeId)?.closeTerminalPane?.(target.tabId, target.leafId, worktreeId)
  }

  /** A paired client's close of one pane: stops only that pane's process, commits only that pane. */
  protected async closeMobileSessionTerminalPane(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): Promise<boolean> {
    const { parentTabId: tabId, leafId } = tab
    const pane = captureMobileTerminalPane(
      tab,
      () => this.mobileSessionTabsByWorktree.get(worktreeId),
      (row) => this.findPtyForMobileTerminalTab(worktreeId, row),
      () =>
        this.store
          ? this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId).flatMap(
              (id) => this.store?.getWorkspaceSession?.(id) ?? []
            )
          : []
    )
    if (!(await pane.stop(this.ptyController, this.tabs.has(tabId))) || !pane.current()) {
      return false
    }
    try {
      await this.closeTerminalPane(worktreeId, { kind: 'pane', tabId, leafId }, pane.current)
      return true
    } catch (error) {
      if (error instanceof Error && error.message === 'terminal_pane_owner_changed') {
        return false
      }
      throw error
    }
  }

  private retireClosedTerminalLeafFromMobileSnapshot(
    worktreeId: string,
    tabId: string,
    leafId: string
  ): void {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const tab = snapshot?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' &&
        candidate.parentTabId === tabId &&
        candidate.leafId === leafId
    )
    // Why: a renderer that lists the tab republishes its own snapshot once it drops the pane.
    if (!snapshot || !tab || this.tabs.has(tabId)) {
      return
    }
    const proof = this.getMobileSessionTerminalRetirementProof(worktreeId, tab)
    const retired = retireTerminalSurfacesFromSnapshot({
      snapshot,
      ptyId: tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[leafId] ?? '',
      exactSurfaces: [{ parentTabId: tabId, leafId }],
      exactOnly: true,
      ...(proof ? { retirementProofs: [proof] } : {})
    })
    if (retired) {
      this.storeMobileSessionSnapshot(worktreeId, retired.snapshot)
      this.notifyMobileSessionTabsChanged(worktreeId)
    }
  }

  protected emitMobileSessionTabsSnapshot(snapshot: RuntimeMobileSessionTabsSnapshot): void {
    if (this.mobileSessionTabListeners.size === 0) {
      return
    }
    this.createMobileSessionTabsDelivery()(
      this.toMobileSessionTabsResult(snapshot),
      ++this.mobileSessionTabsChangeSequence
    )
  }

  /** Recompute this client's reconciliation holds and selection, setting and clearing flags so earlier frames or other clients cannot leak authority. */
  protected projectMobileSessionTabsForClient(
    result: RuntimeMobileSessionTabsResult,
    clientNavigationId?: string
  ): RuntimeMobileSessionTabsResult {
    return this.clientSessionTabSelections.project(
      this.withSessionTabsHolds(result, clientNavigationId),
      clientNavigationId
    )
  }

  protected withSessionTabsHolds(result: RuntimeMobileSessionTabsResult, navigationId?: string) {
    const held = this.clientHostedPageReconciliation.holdFor(result, navigationId, Date.now())
    return holdAgentSessionInventory(held, this.structuredAgentSessionInventoryUnverifiable)
  }

  protected async refreshMobileSessionPtyRecords(
    targetWorktreeId: string | null = null
  ): Promise<Set<string> | null> {
    const inventory = await this.refreshMobileSessionPtyInventory(targetWorktreeId)
    return inventory ? new Set(inventory.livePtyIds) : null
  }

  protected async refreshMobileSessionPtyInventory(
    targetWorktreeId: string | null = null
  ): Promise<PtyControllerInventory | null> {
    // Targeted mobile polls must not queue behind an aggregate census that may
    // be waiting on an unrelated SSH provider.
    if (targetWorktreeId !== null && targetWorktreeId !== FLOATING_TERMINAL_WORKTREE_ID) {
      return this.performMobileSessionPtyRecordsRefresh(targetWorktreeId)
    }
    if (targetWorktreeId !== FLOATING_TERMINAL_WORKTREE_ID) {
      // Fleet-wide refreshes share one aggregate controller inventory.
      const pending = this.pendingMobileSessionPtyAggregateInventoryRefresh
      if (pending) {
        return pending
      }
      // Coalesce reconnect exit bursts into one authoritative daemon inventory instead of one cross-generation RPC per stale tab.
      const refresh = this.performMobileSessionPtyRecordsRefresh(targetWorktreeId).finally(() => {
        if (this.pendingMobileSessionPtyAggregateInventoryRefresh === refresh) {
          this.pendingMobileSessionPtyAggregateInventoryRefresh = null
        }
      })
      this.pendingMobileSessionPtyAggregateInventoryRefresh = refresh
      return refresh
    }
    return await this.performMobileSessionPtyRecordsRefresh(targetWorktreeId)
  }
}
