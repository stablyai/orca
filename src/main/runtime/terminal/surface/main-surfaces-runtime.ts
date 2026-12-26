// The runtime's main surfaces, which answer pane questions from main's layout
// and write the session.tabs rows of the workspaces main owns.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { executionHostOfPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import {
  workspaceIdentityFor,
  type WorkspaceIdentityHostHint
} from '../../window-ownership/workspace-identity-resolution'
import * as surfaceWorkspaceLookup from '../../window-ownership/runtime-surface-workspace-lookup'
import { OrcaRuntimeWithSyncWindowGraph } from '../../session-graph/session-window-graph'
import {
  collectRuntimeBrowserPageIds,
  emptyMobileSessionTabsSnapshot,
  mainTerminalSurfaces,
  startedMainTerminalSurfaces
} from './main-terminal-surfaces'
import { createMainRowExternalChangeReader } from './main-owned-session-rows'
import { RetainedSourcePartitionExclusionCache } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-retained-source-session'
import { MovedSourceWorkspaceCache } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-moved-source-workspaces'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { MainSessionTabRows } from '../../session-tabs/layout/main-session-tab-rows'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph,
  type RuntimeSyncWindowGraphResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isHeadlessBuiltPublication } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import type { HeadlessMobileTabPreservation } from '../../session-tabs/restoration/mobile-session-preservation'
import type { BrowserTabLiveRowFields } from '../../../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { runtimeBrowserEngineSessionTabs } from '../../browser/installation/runtime-browser-commands-factory'
import { paneOfPty, type PtyPane, type PtyPaneSource, type PtyPaneOf } from './pty-pane-query'

type BrowserTabLiveRowReader = (
  browserTabId: string,
  shownPageId: string | null
) => BrowserTabLiveRowFields

// No live guest: rows keep their saved icon and page fields.
const NO_LIVE_PAGE: BrowserTabLiveRowFields = { certificateFailure: null }

const MAIN_REPUBLISH = { includeAgentSenders: false, republishedByMain: true } as const

export abstract class OrcaRuntimeWithMainSurfaces extends OrcaRuntimeWithSyncWindowGraph {
  abstract get workspaceLayoutReads(): WorkspaceLayoutReads
  protected abstract readonly headlessTabPreservation: HeadlessMobileTabPreservation

  async syncWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: { includeAgentSenders?: boolean; permanentHeadless?: boolean }
  ): Promise<RuntimeSyncWindowGraphResult> {
    return this.installWindowGraph(windowId, graph, options)()
  }

  /** Installs the graph, then tells the sidebar what it changed. */
  protected installWindowGraph(
    ...args: Parameters<typeof this.installGraph>
  ): ReturnType<typeof this.installGraph> {
    const activity = this.sidebarFacts?.workspaceActivity
    const before = activity?.shownPanes()
    const reply = this.installGraph(...args)
    if (activity && before) {
      const delta = this.lastInstallActivityDelta
      this.lastInstallActivityDelta = null
      activity.graphInstalled(before, delta)
    }
    return reply
  }

  /** The window's graph with main's own panes merged across all live windows. */
  protected withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    republishedByMain = false
  ): RuntimeSyncWindowGraph {
    const ownedBefore = this.activeScopedTitleAuthority
      ? (startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null)
      : null
    const composed = this.mainSurfaces().withMainSurfaces(windowId, graph, republishedByMain)
    if (ownedBefore && this.activeScopedTitleAuthority) {
      this.activeScopedTitleAuthority.recordOwnershipChange(
        ownedBefore,
        this.mainSurfaces().ownedWorkspaces()
      )
    }
    if (!republishedByMain && windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      const generation =
        'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : (this.graphAuthority.publishers.get(windowId)?.rendererGeneration ??
            (windowId === this.authoritativeWindowId
              ? this.graphAuthority.rendererGeneration
              : null))
      const { reset, changedWorkspaces } = this.graphAuthority.publishers.views.recordWindow(
        windowId,
        generation,
        graph.viewByWorkspace
      )
      // Main writes the rows of what it owns; an authoritative generation change seeds/restamps all,
      // while incremental reports and secondary windows touch only their changed workspaces.
      if (reset && windowId === this.authoritativeWindowId) {
        this.refreshMainOwnedRows(undefined)
      } else if (changedWorkspaces.length > 0) {
        this.refreshMainOwnedRows(changedWorkspaces)
      }
    }
    return composed
  }

  // Main's index answers with or without a window's graph: each layout write is a new partition.
  protected paneOfPty(pty: PtyPaneSource | null | undefined): PtyPane {
    return paneOfPty(pty, (ptyId) => this.mainSurfaces().findPaneForPty(ptyId))
  }

  protected captureTerminalPaneReader(): PtyPaneOf {
    const mainPane = this.mainSurfaces().capturePaneLookup()
    return (pty) => paneOfPty(pty, mainPane)
  }

  protected mainWritesSessionRows(worktreeId: string): boolean {
    return this.mainSurfaces().writesRowsOf(worktreeId)
  }

  protected captureMainOwnership(): (worktreeId: string) => boolean {
    const owned = startedMainTerminalSurfaces(this)?.ownedWorkspaces()
    return owned ? (worktreeId) => owned.has(worktreeId) : () => false
  }

  /** Main's rows of the workspaces it owns, after a window graph or a client's view report. */
  protected refreshMainOwnedRows(only?: Iterable<string>): void {
    this.mainSurfaces().refreshOwnedRows(only)
  }

  private readBrowserTabLiveRow: BrowserTabLiveRowReader = () => NO_LIVE_PAGE
  private readExternalRowChanges: ReturnType<typeof createMainRowExternalChangeReader> | null = null

  private externalRowChanges(since: unknown) {
    this.readExternalRowChanges ??= createMainRowExternalChangeReader({
      store: () => this.store,
      viewReports: this.graphAuthority.publishers.views,
      heldRows: this.mobileSessionTabsByWorktree,
      hasHostWindow: () => this.graphAuthority.hasHostWindow(),
      rendererGeneration: () => this.authoritativeRendererGeneration()
    })
    return this.readExternalRowChanges(since)
  }

  /** The browser host's reader of a tab's live row fields (its pages' guests). */
  setBrowserTabLiveRowReader(reader: BrowserTabLiveRowReader): void {
    this.readBrowserTabLiveRow = reader
  }

  /** A window page's live row fields changed: main's rows of its workspace take them. */
  windowBrowserPageChanged(worktreeId: string): void {
    if (this.mainWritesSessionRows(worktreeId)) {
      this.refreshMainOwnedRows([worktreeId])
    }
  }

  protected mainOwnedViewReported = (workspaces: Iterable<string>): void => {
    this.refreshMainOwnedRows(workspaces)
  }

  /** A main-written workspace's live browser pages (client-hosted, offscreen), which its layout
   *  never lists. A workspace main holds no rows for starts from none, so its only pages still show. */
  protected refreshRuntimeBrowserPages(worktreeId: string): boolean {
    const instanceId = this.store?.getWorktreeMeta?.(worktreeId)?.instanceId
    const stored =
      this.mobileSessionTabsByWorktree.get(worktreeId) ??
      emptyMobileSessionTabsSnapshot(worktreeId, instanceId, this.mainRowsEpoch(undefined))
    this.headlessBrowserTabs.reconcile(worktreeId, stored)
    return true
  }

  private authoritativeRendererGeneration(): string | null {
    return (
      this.graphAuthority.publishers.views.generationOf(this.authoritativeWindowId) ??
      this.graphAuthority.rendererGeneration
    )
  }

  /** The epoch main's rows go out under: the authoritative window's generation, else a headless epoch
   *  (headless activation reads that prefix), kept stable across N windows while authority stays the same. */
  private mainRowsEpoch(previous: string | undefined): string {
    return (
      (this.graphAuthority.hasHostWindow() && this.authoritativeRendererGeneration()) ||
      (previous && isHeadlessBuiltPublication(previous)
        ? previous
        : `headless:${Date.now().toString(36)}`)
    )
  }

  protected savedStructuredSessionTabOrder(worktreeId: string): MainSessionTabRows | undefined {
    return this.mainSurfaces().savedSessionTabsOf(worktreeId) ?? undefined
  }

  private readonly retainedSourceExclusions = new RetainedSourcePartitionExclusionCache()
  private readonly movedSourceWorkspaces = new MovedSourceWorkspaceCache()

  protected abstract isPureClientPartitionExcluded(hostId: string): boolean

  protected isLayoutPartitionExcluded(hostId: string): boolean {
    return (
      this.isPureClientPartitionExcluded(hostId) ||
      this.retainedSourceExclusions.isExcluded(this.store, hostId)
    )
  }

  protected refreshRetainedSourcePartitionExclusions(
    invalidate: (hostId: ExecutionHostId) => void
  ): void {
    this.retainedSourceExclusions.refresh(this.store, invalidate)
    this.movedSourceWorkspaces.refresh(this.store, invalidate)
  }

  /** Null for a moved workspace: its old rows would replace the server's tabs in a window. */
  protected layoutStreamHomeOf(
    key: string
  ): ReturnType<typeof this.tryGetWorkspaceSessionHostIdForWorktree> {
    const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(key)
    return hostId && this.movedSourceWorkspaces.has(this.store, hostId, key) ? null : hostId
  }

  private mainSurfaces(): ReturnType<typeof mainTerminalSurfaces> {
    const host = (): MainTerminalSurfacesHost => ({
      store: () => this.store,
      reads: () => this.workspaceLayoutReads,
      homeHostId: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
      routeListingToken: () => this.getTwinRepoRouteListingToken(),
      isExcludedPartition: (hostId) => this.isLayoutPartitionExcluded(hostId),
      registered: (ptyId) => this.ptysById.get(ptyId) ?? null,
      exited: (ptyId) => this.getPtyLivenessVerdict(ptyId)?.status === 'exited',
      onPtyStateChanged: (listener) => this.terminalIdentity.handleTouches.listenPty(listener),
      isLeafBoundToPty: (tabId, leafId, ptyId) => {
        const leaf = this.leaves.get(this.getLeafKey(tabId, leafId))
        return Boolean(
          leaf &&
          leaf.ptyId === ptyId &&
          leaf.connected &&
          leaf.writable === (this.graphStatus === 'ready')
        )
      },
      paneStartFact: (paneKey, binding) => this.paneStarts.startStatuses.get(paneKey, binding),
      readyGraphPublisher: () => (this.graphStatus === 'ready' ? this.authoritativeWindowId : null),
      publish: (publisher, next) => {
        try {
          this.installWindowGraph(publisher, next, MAIN_REPUBLISH)
        } catch (error) {
          // As when this ran as an unawaited sync: a refused install is reported, not thrown into the writer.
          void Promise.reject(error)
        }
      },
      heldRows: () => this.mobileSessionTabsByWorktree,
      replaceHeldRows: (worktreeId, next, projectedOrder) => {
        const before = this.mobileSessionTabsByWorktree.get(worktreeId)
        // A store that keeps the rows it holds has nothing new for clients.
        const changed = this.storeMobileSessionSnapshot(worktreeId, next, projectedOrder) !== before
        if (changed) {
          this.sessionTabsPublication.schedule(worktreeId)
        }
        return changed
      },
      fenceRows: (rows) => {
        this.nativeChatDraftResolutions.reconcile(rows)
        return this.sessionSurfaceMembership.fenceSnapshot(
          this.nativeChatDraftResolutions.applyFence(rows)
        )
      },
      fenceRowsReadOnly: (rows) =>
        this.sessionSurfaceMembership.fenceSnapshot(
          this.nativeChatDraftResolutions.applyFence(rows)
        ),
      viewOf: (worktreeId) =>
        this.graphAuthority.publishers.views.viewOf(
          worktreeId,
          this.graphAuthority.hasHostWindow()
        ),
      publicationEpoch: (previous) => this.mainRowsEpoch(previous),
      worktreeInstanceId: (worktreeId) => this.store?.getWorktreeMeta?.(worktreeId)?.instanceId,
      keepsRuntimePage: (held, row) => this.headlessTabPreservation.keeps(held, row),
      runtimePageIds: (worktreeId) => this.runtimeBrowserPageIds(worktreeId),
      livePage: (row) => this.readBrowserTabLiveRow(row.browserWorkspaceId, row.browserPageId),
      externalRowChanges: (since) => this.externalRowChanges(since),
      isQuitting: () => this.isFrozenForQuit()
    })
    return mainTerminalSurfaces(this, host)
  }

  private runtimeBrowserPageIds(worktreeId: string): ReadonlySet<string> {
    const backend = this.offscreenBrowserBackend
    return collectRuntimeBrowserPageIds({
      worktreeId,
      registryPages: getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId),
      backend,
      bridge: this.agentBrowserBridge,
      unstartedServeTabs: backend ? this.serveBrowserTabs.listUnstarted(worktreeId) : [],
      engineSessionTabs: backend ? undefined : runtimeBrowserEngineSessionTabs(worktreeId)
    })
  }

  resolveWorkspaceIdentity(
    worktreeId: string,
    hostHint?: ExecutionHostId | WorkspaceIdentityHostHint | null
  ): WorkspaceIdentity {
    return workspaceIdentityFor(worktreeId, hostHint, () => {
      const partition = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
      return partition ? executionHostOfPartition(partition) : null
    })
  }

  private surfaceWorkspaceIndex(): surfaceWorkspaceLookup.RuntimeSurfaceWorkspaceIndex {
    return {
      resolveWorkspaceIdentity: (id, hostHint) => this.resolveWorkspaceIdentity(id, hostHint),
      tabs: this.tabs,
      leaves: this.leaves,
      ptysById: this.ptysById,
      mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
      getHostIds: () =>
        surfaceWorkspaceLookup.defaultWorkspaceSessionHostIds(
          this.store?.getWorkspaceSessionHostIds?.()
        ),
      readLayoutPartition: (hostId) => this.workspaceLayoutReads.readPartition(hostId)
    }
  }

  findWorkspaceForTab(tabId: string): WorkspaceIdentity | null {
    return surfaceWorkspaceLookup.findRuntimeWorkspaceForTab(this.surfaceWorkspaceIndex(), tabId)
  }

  findWorkspaceForPty(ptyId: string): WorkspaceIdentity | null {
    return surfaceWorkspaceLookup.findRuntimeWorkspaceForPty(this.surfaceWorkspaceIndex(), ptyId)
  }

  findWorkspaceForBrowserPage(browserPageId: string): WorkspaceIdentity | null {
    return surfaceWorkspaceLookup.findRuntimeWorkspaceForBrowserPage(
      this.surfaceWorkspaceIndex(),
      browserPageId
    )
  }
}
