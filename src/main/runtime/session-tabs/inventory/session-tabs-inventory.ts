import { visibleGraphChangedWorktrees } from '../../session-graph/visible-graph-changed-worktrees'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { LocalTerminalCensus } from './local-terminal-census'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as ScheduleMobileSessionTabsChangedMethods } from '../publication/session-tabs-change-publication'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree as ResolveBrowserNetworkExecutionHostForWorktreeMethods } from '../../terminal/launch/terminal-workspace-scope'
import type { OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession as HydrateHeadlessMobileSessionTabsFromWorkspaceSessionMethods } from '../restoration/mobile-session-hydration'
import type { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs as BuildHeadlessMobileSessionBrowserTabsMethods } from '../../session-lifecycle/projection/build-headless-mobile-session-browser-tabs'
import type { OrcaRuntimeWithRestoreLivePairedRendererSessionOwnedMobileTerminals as RestoreLivePairedRendererSessionOwnedMobileTerminalsMethods } from '../restoration/renderer-session-terminal-rescue'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as PruneMobileSessionTabGroupLayoutMethods } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeWithMainSurfaces } from '../../terminal/surface/main-surfaces-runtime'
import { withRuntimeBrowserEngineSessionTabsPass } from '../../browser/installation/runtime-browser-commands-factory'

function assertRequestActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}

export abstract class OrcaRuntimeWithCollectMobileVisibleGraphChangedWorktrees extends OrcaRuntimeWithMainSurfaces {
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

  protected abstract scheduleMobileSessionTabsChanged(
    ...args: Parameters<ScheduleMobileSessionTabsChangedMethods['scheduleMobileSessionTabsChanged']>
  ): ReturnType<ScheduleMobileSessionTabsChangedMethods['scheduleMobileSessionTabsChanged']>

  private readonly localTerminalCensus = new LocalTerminalCensus(
    this.sessionTabsInventoryPublication,
    {
      hasPtyController: () => Boolean(this.ptyController),
      getPtyControllerGeneration: () => this.ptyControllerGeneration,
      listResolvedWorktrees: () => this.listResolvedWorktrees(),
      refreshLocalPtyRecords: (worktrees) =>
        this.refreshPtyWorktreeRecordsWithControllerInventory(
          worktrees,
          null,
          undefined,
          null,
          false,
          {
            includeForegroundProcessEvidence: false,
            refreshForegroundAgents: false,
            supersedesPendingListings: false
          }
        )
    }
  )

  refreshAuthoritativeTerminalInventory(): ReturnType<LocalTerminalCensus['refresh']> {
    return this.localTerminalCensus.refresh()
  }

  /** Whether a terminal could live on a known host the local census never asks. */
  knowsNonLocalTerminalHost(): boolean {
    return this.terminalHostScope.knowsHostOutside(new Set([LOCAL_EXECUTION_HOST_ID]))
  }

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
      withRuntimeBrowserEngineSessionTabsPass(() => {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(explicitWorktreeId, {
          allowAttachedWindow: true,
          onlyRuntimeOwnedTerminals: true
        })
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(explicitWorktreeId)
      })
      await this.refreshMobileSessionPtyRecords(explicitWorktreeId)
      // Refresh may find surviving PTYs under the host's original path spelling.
      const resolvedId =
        this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ?? explicitWorktreeId
      this.restoreLivePairedRendererSessionOwnedMobileTerminals(resolvedId)
      return await this.getMobileSessionTabsForWorktree(resolvedId, clientNavigationId, options)
    }
    const worktree = await this.resolveWorkspaceSelector(worktreeSelector)
    withRuntimeBrowserEngineSessionTabsPass(() => {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktree.id, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      })
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktree.id)
    })
    await this.refreshMobileSessionPtyRecords()
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(worktree.id)
    return await this.getMobileSessionTabsForWorktree(worktree.id, clientNavigationId, options)
  }

  async listAllMobileSessionTabs(
    clientNavigationId?: string,
    options?: { includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult[]> {
    return (
      await this.collectAllMobileSessionTabs(clientNavigationId, { ...options, redoOnChange: true })
    ).snapshots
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
    options?: { includeAgentSenders?: boolean; redoOnChange?: boolean },
    signal?: AbortSignal
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    ptyInventory: PtyControllerInventory | null
    changeSequence: number
    provenCurrent: boolean
  }> {
    withRuntimeBrowserEngineSessionTabsPass(() => {
      for (const worktreeId of this.getKnownWorkspaceSessionWorktreeIds()) {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
          allowAttachedWindow: true,
          onlyRuntimeOwnedTerminals: true
        })
      }
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession()
    })
    const ptyInventory = await this.refreshMobileSessionPtyInventory()
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(null)
    const { snapshots, changeSequence, provenCurrent } = await this.collectMobileSessionTabsFrames(
      () => this.mobileSessionTabsByWorktree.values(),
      options?.includeAgentSenders,
      clientNavigationId,
      { signal, redoOnChange: options?.redoOnChange, coalesce: true }
    )
    return { snapshots, ptyInventory, changeSequence, provenCurrent }
  }

  async listAllMobileSessionTabsInventory(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean }
  ): Promise<{ snapshots: RuntimeMobileSessionTabsResult[]; authoritative?: true }> {
    const { snapshots, authoritative } = await this.collectSessionTabsInventoryWithEpoch(
      clientNavigationId,
      signal,
      { ...options, redoOnChange: true }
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
    return await this.collectSessionTabsInventoryWithEpoch(clientNavigationId, signal, options)
  }

  private async collectSessionTabsInventoryWithEpoch(
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean; redoOnChange?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    assertRequestActive(signal)
    const primedPublicationEpoch = this.sessionTabsInventoryPublication.getAuthoritativeEpoch()
    const primed = await this.collectAllMobileSessionTabs(clientNavigationId, options, signal)
    assertRequestActive(signal)
    if (
      primedPublicationEpoch !== null &&
      this.sessionTabsInventoryPublication.getAuthoritativeEpoch() === primedPublicationEpoch
    ) {
      return await this.settleSessionTabsInventory(primed, clientNavigationId, signal, options)
    }
    while (true) {
      const publicationEpoch = this.sessionTabsInventoryPublication.getAuthoritativeEpoch()
      if (publicationEpoch === null) {
        await this.sessionTabsInventoryPublication.waitUntilPublished(signal)
        continue
      }
      const inventory = await this.collectAllMobileSessionTabs(clientNavigationId, options, signal)
      assertRequestActive(signal)
      if (this.sessionTabsInventoryPublication.getAuthoritativeEpoch() === publicationEpoch) {
        return await this.settleSessionTabsInventory(inventory, clientNavigationId, signal, options)
      }
    }
  }

  protected async settleSessionTabsInventory(
    inventory: {
      snapshots: RuntimeMobileSessionTabsResult[]
      ptyInventory: PtyControllerInventory | null
      changeSequence: number
      provenCurrent: boolean
    },
    clientNavigationId?: string,
    signal?: AbortSignal,
    options?: { includeAgentSenders?: boolean; redoOnChange?: boolean }
  ): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    authoritative?: true
    changeSequence: number
  }> {
    if (inventory.provenCurrent && this.isCompletePtyCensus(inventory.ptyInventory)) {
      return {
        snapshots: inventory.snapshots,
        authoritative: true,
        changeSequence: inventory.changeSequence
      }
    }
    if (!inventory.provenCurrent) {
      // Unsettled under sustained churn: never certify authoritative and schedule follow-up delivery.
      this.scheduleFollowUpSessionTabsPublication()
      return { snapshots: inventory.snapshots, changeSequence: inventory.changeSequence }
    }
    const retried = await this.collectAllMobileSessionTabs(clientNavigationId, options, signal)
    assertRequestActive(signal)
    if (!retried.provenCurrent) {
      this.scheduleFollowUpSessionTabsPublication()
    }
    return { snapshots: retried.snapshots, changeSequence: retried.changeSequence }
  }

  private isCompletePtyCensus(inventory: PtyControllerInventory | null): boolean {
    return !!inventory && !this.terminalHostScope.knowsHostOutside(inventory.queriedHostIds)
  }

  private scheduleFollowUpSessionTabsPublication(): void {
    if (this.mobileSessionTabListeners.size === 0) {
      return
    }
    for (const worktreeId of this.mobileSessionTabsByWorktree.keys()) {
      this.scheduleMobileSessionTabsChanged(worktreeId)
    }
  }

  supportsAuthoritativeSessionTabsInventory(): boolean {
    return process.env.ORCA_E2E_DISABLE_AUTHORITATIVE_SESSION_TABS_INVENTORY !== '1'
  }
}
