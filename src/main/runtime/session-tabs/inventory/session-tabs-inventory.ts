import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { visibleGraphChangedWorktrees } from '../../session-graph/visible-graph-changed-worktrees'
import type { RuntimeSessionTabsInventoryPublication as SessionTabsInventoryPublicationMethods } from './session-tabs-inventory-publication'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as ScheduleMobileSessionTabsChangedMethods } from '../publication/session-tabs-change-publication'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree as ResolveBrowserNetworkExecutionHostForWorktreeMethods } from '../../terminal/launch/terminal-workspace-scope'
import type { OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession as HydrateHeadlessMobileSessionTabsFromWorkspaceSessionMethods } from '../restoration/mobile-session-hydration'
import type { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs as BuildHeadlessMobileSessionBrowserTabsMethods } from '../../session-lifecycle/projection/build-headless-mobile-session-browser-tabs'
import type { OrcaRuntimeWithRestoreLivePairedRendererSessionOwnedMobileTerminals as RestoreLivePairedRendererSessionOwnedMobileTerminalsMethods } from '../restoration/renderer-session-terminal-rescue'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree as TouchMobileSessionTabsForWorktreeMethods } from '../restoration/mobile-session-membership'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as PruneMobileSessionTabGroupLayoutMethods } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { OrcaRuntimeWithSyncWindowGraph } from '../../session-graph/session-window-graph'
import { mainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { MainTerminalSurfacesHost } from '../../terminal/surface/main-terminal-surfaces-host'
import type { WorkspaceLayoutReads } from '../../terminal/surface/workspace-layout-stream'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { PaneStartStatuses } from '../../terminal/surface/pane-start-statuses'
import {
  paneOfPty,
  type PtyPane,
  type PtyPaneSource,
  type PtyPaneOf
} from '../../terminal/surface/pty-pane-query'

export abstract class OrcaRuntimeWithCollectMobileVisibleGraphChangedWorktrees extends OrcaRuntimeWithSyncWindowGraph {
  abstract get workspaceLayoutReads(): WorkspaceLayoutReads
  declare protected readonly paneStartStatuses: PaneStartStatuses | null

  /** Layout-owner builds: the window's graph with main's own panes for what main owns. */
  protected withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph
  ): RuntimeSyncWindowGraph {
    return this.mainSurfaces().withMainSurfaces(windowId, graph)
  }

  // Main's index answers with or without a window's graph: each layout write is a new partition.
  protected paneOfPty(pty: PtyPaneSource | null | undefined): PtyPane {
    return paneOfPty(pty, (ptyId) => this.mainSurfaces().findPaneForPty(ptyId))
  }

  protected terminalHoldsKnownPane(
    pty: RuntimePtyWorktreeRecord,
    assigneePaneKey: string
  ): boolean {
    return ORCA_LAYOUT_OWNER_IS_MAIN
      ? this.mainSurfaces().holdsTerminalAtPane(pty, assigneePaneKey)
      : !!pty.paneKey && isEquivalentPaneKey(pty.paneKey, assigneePaneKey)
  }

  protected captureTerminalPaneReader(): PtyPaneOf {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return (pty) => paneOfPty(pty, () => null)
    }
    const mainPane = this.mainSurfaces().capturePaneLookup()
    return (pty) => paneOfPty(pty, mainPane)
  }

  protected savedStructuredSessionTabOrder(worktreeId: string): MainSessionTabRows | undefined {
    return this.mainSurfaces().savedSessionTabsOf(worktreeId) ?? undefined
  }

  private mainSurfaces(): ReturnType<typeof mainTerminalSurfaces> {
    const host = (): MainTerminalSurfacesHost => ({
      store: () => this.store,
      reads: () => this.workspaceLayoutReads,
      homeHostId: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
      registered: (ptyId) => this.ptysById.get(ptyId) ?? null,
      // Certified exit only: a dropped relay leaves records disconnected but unverifiable.
      exited: (ptyId) => this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict.status === 'exited',
      live: (ptyId) => this.ptysById.get(ptyId)?.connected === true,
      paneStartFact: (paneKey, binding) => this.paneStartStatuses?.get(paneKey, binding) ?? null,
      readyGraphPublisher: () => (this.graphStatus === 'ready' ? this.authoritativeWindowId : null),
      publish: (publisher, next) => {
        this.syncWindowGraph(publisher, next, { includeAgentSenders: false })
      },
      heldRows: () => this.mobileSessionTabsByWorktree,
      replaceHeldRows: (worktreeId, next) => {
        this.storeMobileSessionSnapshot(worktreeId, next)
        this.scheduleMobileSessionTabsChanged(worktreeId)
      },
      fenceExited: (rows) => this.applyMobileSessionRetirementFences(rows)
    })
    return mainTerminalSurfaces(this, host)
  }

  protected abstract getAuthoritativeSessionTabsInventoryEpoch(
    ...args: Parameters<
      SessionTabsInventoryPublicationMethods['getAuthoritativeSessionTabsInventoryEpoch']
    >
  ): ReturnType<SessionTabsInventoryPublicationMethods['getAuthoritativeSessionTabsInventoryEpoch']>

  protected abstract applyMobileSessionRetirementFences(
    ...args: Parameters<
      TouchMobileSessionTabsForWorktreeMethods['applyMobileSessionRetirementFences']
    >
  ): ReturnType<TouchMobileSessionTabsForWorktreeMethods['applyMobileSessionRetirementFences']>

  protected abstract getMobileSessionTabsForWorktree(
    ...args: Parameters<ScheduleMobileSessionTabsChangedMethods['getMobileSessionTabsForWorktree']>
  ): ReturnType<ScheduleMobileSessionTabsChangedMethods['getMobileSessionTabsForWorktree']>

  protected abstract getValidatedExplicitWorktreeIdSelector(
    ...args: Parameters<
      ResolveBrowserNetworkExecutionHostForWorktreeMethods['getValidatedExplicitWorktreeIdSelector']
    >
  ): ReturnType<
    ResolveBrowserNetworkExecutionHostForWorktreeMethods['getValidatedExplicitWorktreeIdSelector']
  >

  abstract getExplicitSessionWorktreeIdSelector(
    ...args: Parameters<
      ResolveBrowserNetworkExecutionHostForWorktreeMethods['getExplicitSessionWorktreeIdSelector']
    >
  ): ReturnType<
    ResolveBrowserNetworkExecutionHostForWorktreeMethods['getExplicitSessionWorktreeIdSelector']
  >

  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...args: Parameters<
      HydrateHeadlessMobileSessionTabsFromWorkspaceSessionMethods['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
    >
  ): ReturnType<
    HydrateHeadlessMobileSessionTabsFromWorkspaceSessionMethods['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
  >

  protected abstract projectMobileSessionTabsForClient(
    ...args: Parameters<
      BuildHeadlessMobileSessionBrowserTabsMethods['projectMobileSessionTabsForClient']
    >
  ): ReturnType<BuildHeadlessMobileSessionBrowserTabsMethods['projectMobileSessionTabsForClient']>

  protected abstract refreshMobileSessionPtyInventory(
    ...args: Parameters<
      BuildHeadlessMobileSessionBrowserTabsMethods['refreshMobileSessionPtyInventory']
    >
  ): ReturnType<BuildHeadlessMobileSessionBrowserTabsMethods['refreshMobileSessionPtyInventory']>

  protected abstract refreshMobileSessionPtyRecords(
    ...args: Parameters<
      BuildHeadlessMobileSessionBrowserTabsMethods['refreshMobileSessionPtyRecords']
    >
  ): ReturnType<BuildHeadlessMobileSessionBrowserTabsMethods['refreshMobileSessionPtyRecords']>

  protected abstract restoreLivePairedRendererSessionOwnedMobileTerminals(
    ...args: Parameters<
      RestoreLivePairedRendererSessionOwnedMobileTerminalsMethods['restoreLivePairedRendererSessionOwnedMobileTerminals']
    >
  ): ReturnType<
    RestoreLivePairedRendererSessionOwnedMobileTerminalsMethods['restoreLivePairedRendererSessionOwnedMobileTerminals']
  >

  protected abstract toMobileSessionTabsFrame(
    ...args: Parameters<PruneMobileSessionTabGroupLayoutMethods['toMobileSessionTabsFrame']>
  ): ReturnType<PruneMobileSessionTabGroupLayoutMethods['toMobileSessionTabsFrame']>

  protected abstract collectMobileSessionTabsFrames(
    ...args: Parameters<PruneMobileSessionTabGroupLayoutMethods['collectMobileSessionTabsFrames']>
  ): ReturnType<PruneMobileSessionTabGroupLayoutMethods['collectMobileSessionTabsFrames']>

  protected abstract waitForSessionTabsInventoryPublication(
    ...args: Parameters<
      SessionTabsInventoryPublicationMethods['waitForSessionTabsInventoryPublication']
    >
  ): ReturnType<SessionTabsInventoryPublicationMethods['waitForSessionTabsInventoryPublication']>

  // Graph changes can alter projected handles/titles without changing snapshot bytes; compare projection fields and fan out affected workspaces.
  protected collectMobileVisibleGraphChangedWorktrees(
    previousTabs: ReadonlyMap<string, RuntimeSyncedTab>,
    previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  ): Set<string> {
    const changed = visibleGraphChangedWorktrees(
      previousTabs,
      previousLeaves,
      this.tabs,
      this.leaves
    )
    return changed
  }

  async listMobileSessionTabs(
    worktreeSelector: string,
    clientNavigationId?: string,
    options?: { includeInitialSurfaceLaunch?: true; includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult> {
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    if (explicitWorktreeId) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(explicitWorktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      })
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(explicitWorktreeId)
      await this.refreshMobileSessionPtyRecords(explicitWorktreeId)
      // Refresh may find surviving PTYs under the host's original path spelling.
      const resolvedId =
        this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ?? explicitWorktreeId
      this.restoreLivePairedRendererSessionOwnedMobileTerminals(resolvedId)
      return await this.getMobileSessionTabsForWorktree(resolvedId, clientNavigationId, options)
    }
    const worktree = await this.resolveWorkspaceSelector(worktreeSelector)
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktree.id, {
      allowAttachedWindow: true,
      onlyRuntimeOwnedTerminals: true
    })
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktree.id)
    await this.refreshMobileSessionPtyRecords()
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(worktree.id)
    return await this.getMobileSessionTabsForWorktree(worktree.id, clientNavigationId, options)
  }

  async listAllMobileSessionTabs(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult[]> {
    return (await this.listAllMobileSessionTabsWithChangeSequence(clientNavigationId, options))
      .snapshots
  }

  async listAllMobileSessionTabsWithChangeSequence(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    changeSequence: number
  }> {
    const inventory = await this.collectAllMobileSessionTabs(clientNavigationId, options)
    return { snapshots: inventory.snapshots, changeSequence: inventory.changeSequence }
  }

  protected async collectAllMobileSessionTabs(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    ptyInventory: PtyControllerInventory | null
    changeSequence: number
  }> {
    for (const worktreeId of this.getKnownWorkspaceSessionWorktreeIds()) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      })
    }
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession()
    const ptyInventory = await this.refreshMobileSessionPtyInventory()
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(null)
    const { snapshots, changeSequence } = await this.collectMobileSessionTabsFrames(
      this.mobileSessionTabsByWorktree.values(),
      options?.includeAgentSenders,
      clientNavigationId
    )
    return { snapshots, ptyInventory, changeSequence }
  }

  async listAllMobileSessionTabsInventory(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; authoritative?: true }> {
    const { snapshots, authoritative } =
      await this.listAllMobileSessionTabsInventoryWithChangeSequence(
        clientNavigationId,
        signal,
        options
      )
    return { snapshots, ...(authoritative ? { authoritative } : {}) }
  }

  async listAllMobileSessionTabsInventoryWithChangeSequence(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    this.assertSessionTabsInventoryRequestActive(signal)
    const primedPublicationEpoch = this.getAuthoritativeSessionTabsInventoryEpoch()
    const primed = await this.collectAllMobileSessionTabs(clientNavigationId, options)
    this.assertSessionTabsInventoryRequestActive(signal)
    if (
      primedPublicationEpoch !== null &&
      this.getAuthoritativeSessionTabsInventoryEpoch() === primedPublicationEpoch
    ) {
      return await this.settleSessionTabsInventory(primed, clientNavigationId, signal, options)
    }
    while (true) {
      const publicationEpoch = this.getAuthoritativeSessionTabsInventoryEpoch()
      if (publicationEpoch === null) {
        await this.waitForSessionTabsInventoryPublication(signal)
        continue
      }
      const inventory = await this.collectAllMobileSessionTabs(clientNavigationId, options)
      this.assertSessionTabsInventoryRequestActive(signal)
      if (this.getAuthoritativeSessionTabsInventoryEpoch() === publicationEpoch) {
        return await this.settleSessionTabsInventory(inventory, clientNavigationId, signal, options)
      }
    }
  }

  protected async settleSessionTabsInventory(
    inventory: {
      snapshots: RuntimeMobileSessionTabsResult[]
      ptyInventory: PtyControllerInventory | null
      changeSequence: number
    },
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    if (this.isCompleteSessionTabsPtyCensus(inventory.ptyInventory)) {
      return {
        snapshots: inventory.snapshots,
        authoritative: true,
        changeSequence: inventory.changeSequence
      }
    }
    const retried = await this.collectAllMobileSessionTabs(clientNavigationId, options)
    this.assertSessionTabsInventoryRequestActive(signal)
    return { snapshots: retried.snapshots, changeSequence: retried.changeSequence }
  }

  supportsAuthoritativeSessionTabsInventory(): boolean {
    return process.env.ORCA_E2E_DISABLE_AUTHORITATIVE_SESSION_TABS_INVENTORY !== '1'
  }

  protected abstract assertSessionTabsInventoryRequestActive(signal?: AbortSignal): void
  protected abstract isCompleteSessionTabsPtyCensus(
    inventory: PtyControllerInventory | null
  ): boolean
}
