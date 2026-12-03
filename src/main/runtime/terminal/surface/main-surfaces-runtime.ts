// Layout-owner builds: the runtime's main surfaces, which answer pane questions from main's layout
// and write the session.tabs rows of the workspaces main owns.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  workspaceIdentityFor,
  type WorkspaceIdentityHostHint
} from '../../window-ownership/workspace-identity-resolution'
import {
  defaultWorkspaceSessionHostIds,
  findRuntimeWorkspaceForBrowserPage,
  findRuntimeWorkspaceForPty,
  findRuntimeWorkspaceForTab,
  type RuntimeSurfaceWorkspaceIndex
} from '../../window-ownership/runtime-surface-workspace-lookup'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree as TouchMobileSessionTabsForWorktreeMethods } from '../../session-tabs/restoration/mobile-session-membership'
import { OrcaRuntimeWithSyncWindowGraph } from '../../session-graph/session-window-graph'
import { mainTerminalSurfaces, startedMainTerminalSurfaces } from './main-terminal-surfaces'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { MainSessionTabRows } from '../../session-tabs/layout/main-session-tab-rows'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeMobileSessionTabsSnapshot,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PaneStartStatuses } from './pane-start-statuses'
import { isHeadlessBuiltPublication } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as PublicationPreservationMethods } from '../../session-tabs/restoration/mobile-session-publication-preservation'
import type { BrowserTabLiveRowFields } from '../../../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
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
  declare protected readonly paneStartStatuses: PaneStartStatuses | null

  /** Layout-owner builds: the window's graph with main's own panes merged across all live windows. */
  protected withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    republishedByMain = false
  ): RuntimeSyncWindowGraph {
    const composed = this.mainSurfaces().withMainSurfaces(windowId, graph, republishedByMain)
    if (!republishedByMain && windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      const generation =
        'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : (this.windowPublishers.get(windowId)?.rendererGeneration ??
            (windowId === this.authoritativeWindowId ? this.rendererGeneration : null))
      const { reset, changedWorkspaces } = this.windowPublishers.views.recordWindow(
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
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return (pty) => paneOfPty(pty, () => null)
    }
    const mainPane = this.mainSurfaces().capturePaneLookup()
    return (pty) => paneOfPty(pty, mainPane)
  }

  protected mainWritesSessionRows(worktreeId: string): boolean {
    return ORCA_LAYOUT_OWNER_IS_MAIN && this.mainSurfaces().writesRowsOf(worktreeId)
  }

  protected captureMainOwnership(): (worktreeId: string) => boolean {
    const owned = ORCA_LAYOUT_OWNER_IS_MAIN
      ? startedMainTerminalSurfaces(this)?.ownedWorkspaces()
      : undefined
    return owned ? (worktreeId) => owned.has(worktreeId) : () => false
  }

  /** Main's rows of the workspaces it owns, after a window graph or a client's view report. */
  protected refreshMainOwnedRows(only?: Iterable<string>): void {
    this.mainSurfaces().refreshOwnedRows(only)
  }

  private readBrowserTabLiveRow: BrowserTabLiveRowReader = () => NO_LIVE_PAGE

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

  protected mainOwnedViewReported = (workspaces: Iterable<string>): void =>
    this.refreshMainOwnedRows(workspaces)

  /** A main-written workspace's live browser pages (client-hosted, offscreen), which its layout
   *  never lists. A workspace main holds no rows for starts from none, so its only pages still show. */
  protected refreshRuntimeBrowserPages(worktreeId: string): boolean {
    const instanceId = this.store?.getWorktreeMeta?.(worktreeId)?.instanceId
    const stored = this.mobileSessionTabsByWorktree.get(worktreeId) ?? {
      worktree: worktreeId,
      ...(instanceId ? { worktreeInstanceId: instanceId } : {}),
      publicationEpoch: this.mainRowsEpoch(undefined),
      snapshotVersion: 0,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: []
    }
    this.reconcileHeadlessMobileSessionBrowserTabs(worktreeId, stored)
    return true
  }

  /** The epoch main's rows go out under: the authoritative window's generation, else a headless epoch
   *  (headless activation reads that prefix), kept stable across N windows while authority stays the same. */
  private mainRowsEpoch(previous: string | undefined): string {
    const generation = this.hasHostWindow()
      ? (this.windowPublishers.views.generationOf(this.authoritativeWindowId) ??
        this.rendererGeneration)
      : null
    if (generation) {
      return generation
    }
    return previous && isHeadlessBuiltPublication(previous)
      ? previous
      : `headless:${Date.now().toString(36)}`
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
      paneStartFact: (paneKey, binding) => this.paneStartStatuses?.get(paneKey, binding) ?? null,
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
      replaceHeldRows: (worktreeId, next) => {
        const before = this.mobileSessionTabsByWorktree.get(worktreeId)
        // A store that keeps the rows it holds has nothing new for clients.
        if (this.storeMobileSessionSnapshot(worktreeId, next) !== before) {
          this.scheduleMobileSessionTabsChanged(worktreeId)
        }
      },
      fenceRows: (rows) => {
        this.nativeChatDraftResolutions.reconcile(rows)
        return this.applyMobileSessionRetirementFences(
          this.nativeChatDraftResolutions.applyFence(rows)
        )
      },
      fenceRowsReadOnly: (rows) =>
        this.applyMobileSessionRetirementFences(this.nativeChatDraftResolutions.applyFence(rows)),
      viewOf: (worktreeId) => this.windowPublishers.views.viewOf(worktreeId, this.hasHostWindow()),
      publicationEpoch: (previous) => this.mainRowsEpoch(previous),
      worktreeInstanceId: (worktreeId) => this.store?.getWorktreeMeta?.(worktreeId)?.instanceId,
      keepsRuntimePage: (held, row) => this.shouldPreserveHeadlessMobileSessionTab(held, row),
      runtimePageIds: (worktreeId) => this.runtimeBrowserPageIds(worktreeId),
      livePage: (row) => this.readBrowserTabLiveRow(row.browserWorkspaceId, row.browserPageId)
    })
    return mainTerminalSurfaces(this, host)
  }

  private runtimeBrowserPageIds(worktreeId: string): ReadonlySet<string> {
    const ids = new Set(
      getRuntimeBrowserPageRegistry(this)
        .listPages(worktreeId)
        .map((page) => page.browserPageId)
    )
    const backend = this.offscreenBrowserBackend
    if (backend) {
      for (const pageId of this.agentBrowserBridge?.getRegisteredTabs(worktreeId).keys() ?? []) {
        if (backend.ownsTab(pageId)) {
          ids.add(pageId)
        }
      }
      for (const tab of this.serveBrowserTabs.listUnstarted(worktreeId)) {
        ids.add(tab.browserPageId)
      }
    }
    return ids
  }

  protected abstract applyMobileSessionRetirementFences(
    ...args: Parameters<
      TouchMobileSessionTabsForWorktreeMethods['applyMobileSessionRetirementFences']
    >
  ): ReturnType<TouchMobileSessionTabsForWorktreeMethods['applyMobileSessionRetirementFences']>

  protected abstract shouldPreserveHeadlessMobileSessionTab(
    ...args: Parameters<PublicationPreservationMethods['shouldPreserveHeadlessMobileSessionTab']>
  ): ReturnType<PublicationPreservationMethods['shouldPreserveHeadlessMobileSessionTab']>

  protected abstract reconcileHeadlessMobileSessionBrowserTabs(
    worktreeId: string,
    existing: RuntimeMobileSessionTabsSnapshot
  ): void

  resolveWorkspaceIdentity(
    worktreeId: string,
    hostHint?: ExecutionHostId | WorkspaceIdentityHostHint | null
  ): WorkspaceIdentity {
    return workspaceIdentityFor(worktreeId, hostHint, () =>
      this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
    )
  }

  private surfaceWorkspaceIndex(): RuntimeSurfaceWorkspaceIndex {
    return {
      resolveWorkspaceIdentity: (id, hostHint) => this.resolveWorkspaceIdentity(id, hostHint),
      tabs: this.tabs,
      leaves: this.leaves,
      ptysById: this.ptysById,
      mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
      getHostIds: () => defaultWorkspaceSessionHostIds(this.store?.getWorkspaceSessionHostIds?.()),
      readLayoutPartition: (hostId) => this.workspaceLayoutReads.readPartition(hostId)
    }
  }

  findWorkspaceForTab(tabId: string): WorkspaceIdentity | null {
    return findRuntimeWorkspaceForTab(this.surfaceWorkspaceIndex(), tabId)
  }

  findWorkspaceForPty(ptyId: string): WorkspaceIdentity | null {
    return findRuntimeWorkspaceForPty(this.surfaceWorkspaceIndex(), ptyId)
  }

  findWorkspaceForBrowserPage(browserPageId: string): WorkspaceIdentity | null {
    return findRuntimeWorkspaceForBrowserPage(this.surfaceWorkspaceIndex(), browserPageId)
  }
}
