// Layout-owner builds: the runtime's main surfaces, which answer pane questions from main's layout
// and write the session.tabs rows of the workspaces main owns.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree as TouchMobileSessionTabsForWorktreeMethods } from '../../session-tabs/restoration/mobile-session-membership'
import { OrcaRuntimeWithSyncWindowGraph } from '../../session-graph/session-window-graph'
import { mainTerminalSurfaces, startedMainTerminalSurfaces } from './main-terminal-surfaces'
import { createMainRowExternalChangeReader } from './main-owned-session-rows'
import { savedSessionTabsOf } from './terminal-surface-index'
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
  declare protected readonly paneStartStatuses: PaneStartStatuses | null

  /** Layout-owner builds: the window's graph with main's own panes for what main owns. */
  protected withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  ): RuntimeSyncWindowGraph {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return graph
    }
    const ownedBefore = this.activeScopedTitleAuthority
      ? (startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null)
      : null
    const composed = this.mainSurfaces().withMainSurfaces(windowId, graph)
    if (ownedBefore && this.activeScopedTitleAuthority) {
      this.activeScopedTitleAuthority.recordOwnershipChange(
        ownedBefore,
        this.mainSurfaces().ownedWorkspaces()
      )
    }
    if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      const generation = 'rendererGeneration' in graph ? graph.rendererGeneration : null
      const { reset } = this.viewReports.recordWindow(
        generation ?? this.rendererGeneration,
        graph.viewByWorkspace
      )
      // Main writes the rows of what it owns; a window report changes them now, not at its next save.
      // A new window generation drops the last one's views, so every workspace may fall back.
      this.refreshMainOwnedRows(reset ? undefined : Object.keys(graph.viewByWorkspace ?? {}))
    }
    return composed
  }

  // Main's index answers with or without a window's graph: each layout write is a new partition.
  protected paneOfPty(pty: PtyPaneSource | null | undefined): PtyPane {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return paneOfPty(pty, () => null)
    }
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
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    this.mainSurfaces().refreshOwnedRows(only)
  }

  private readBrowserTabLiveRow: BrowserTabLiveRowReader = () => NO_LIVE_PAGE
  private readExternalRowChanges: ReturnType<typeof createMainRowExternalChangeReader> | null = null

  private externalRowChanges(since: unknown) {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      throw new Error('layout_owner_disabled')
    }
    this.readExternalRowChanges ??= createMainRowExternalChangeReader({
      store: () => this.store,
      viewReports: this.viewReports,
      heldRows: this.mobileSessionTabsByWorktree,
      hasHostWindow: () => this.hasHostWindow(),
      rendererGeneration: () => this.rendererGeneration
    })
    return this.readExternalRowChanges(since)
  }

  /** The browser host's reader of a tab's live row fields (its pages' guests). */
  setBrowserTabLiveRowReader(reader: BrowserTabLiveRowReader): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    this.readBrowserTabLiveRow = reader
  }

  /** A window page's live row fields changed: main's rows of its workspace take them. */
  windowBrowserPageChanged(worktreeId: string): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (this.mainWritesSessionRows(worktreeId)) {
      this.refreshMainOwnedRows([worktreeId])
    }
  }

  protected mainOwnedViewReported = (workspaces: Iterable<string>): void => {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    this.refreshMainOwnedRows(workspaces)
  }

  /** A main-written workspace's live browser pages (client-hosted, offscreen), which its layout
   *  never lists. A workspace main holds no rows for starts from none, so its only pages still show. */
  protected refreshRuntimeBrowserPages(worktreeId: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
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

  /** The epoch main's rows go out under: the host window's generation, else a headless epoch
   *  (headless activation reads that prefix), kept while the publisher stays the same. */
  private mainRowsEpoch(previous: string | undefined): string {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return ''
    }
    const generation = this.hasHostWindow()
      ? (this.viewReports.reportingWindowGeneration ?? this.rendererGeneration)
      : null
    if (generation) {
      return generation
    }
    return previous && isHeadlessBuiltPublication(previous)
      ? previous
      : `headless:${Date.now().toString(36)}`
  }

  protected savedStructuredSessionTabOrder(worktreeId: string): MainSessionTabRows | undefined {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return (
        savedSessionTabsOf(
          worktreeId,
          (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
          (hostId) => this.store?.getWorkspaceSession?.(hostId) ?? null
        ) ?? undefined
      )
    }
    return this.mainSurfaces().savedSessionTabsOf(worktreeId) ?? undefined
  }

  private mainSurfaces(): ReturnType<typeof mainTerminalSurfaces> {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      throw new Error('layout_owner_disabled')
    }
    const host = (): MainTerminalSurfacesHost => ({
      store: () => this.store,
      reads: () => this.workspaceLayoutReads,
      homeHostId: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
      routeListingToken: () => this.resolvedWorktrees.peek()?.worktrees,
      registered: (ptyId) => this.ptysById.get(ptyId) ?? null,
      // Certified exit only: a dropped relay leaves records disconnected but unverifiable.
      exited: (ptyId) => this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict.status === 'exited',
      isLeafBoundToPty: (tabId, leafId, ptyId) => {
        const leaf = this.leaves.get(this.getLeafKey(tabId, leafId))
        return (
          leaf !== undefined &&
          leaf.ptyId === ptyId &&
          leaf.connected &&
          leaf.writable === (this.graphStatus === 'ready')
        )
      },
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
      replaceHeldRows: (worktreeId, next, projectedOrder) => {
        const before = this.mobileSessionTabsByWorktree.get(worktreeId)
        // A store that keeps the rows it holds has nothing new for clients.
        const changed = this.storeMobileSessionSnapshot(worktreeId, next, projectedOrder) !== before
        if (changed) {
          this.scheduleMobileSessionTabsChanged(worktreeId)
        }
        return changed
      },
      fenceRows: (rows) => {
        this.nativeChatDraftResolutions.reconcile(rows)
        return this.applyMobileSessionRetirementFences(
          this.nativeChatDraftResolutions.applyFence(rows)
        )
      },
      fenceRowsReadOnly: (rows) =>
        this.applyMobileSessionRetirementFences(this.nativeChatDraftResolutions.applyFence(rows)),
      viewOf: (worktreeId) => this.viewReports.viewOf(worktreeId, this.hasHostWindow()),
      publicationEpoch: (previous) => this.mainRowsEpoch(previous),
      worktreeInstanceId: (worktreeId) => this.store?.getWorktreeMeta?.(worktreeId)?.instanceId,
      keepsRuntimePage: (held, row) => this.shouldPreserveHeadlessMobileSessionTab(held, row),
      runtimePageIds: (worktreeId) => this.runtimeBrowserPageIds(worktreeId),
      livePage: (row) => this.readBrowserTabLiveRow(row.browserWorkspaceId, row.browserPageId),
      externalRowChanges: (since) => this.externalRowChanges(since)
    })
    return mainTerminalSurfaces(this, host)
  }

  private runtimeBrowserPageIds(worktreeId: string): ReadonlySet<string> {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return new Set()
    }
    const ids = new Set(
      getRuntimeBrowserPageRegistry(this)
        .pagesOf(worktreeId)
        .map((page) => page.browserPageId)
    )
    const backend = this.offscreenBrowserBackend
    const bridge = this.agentBrowserBridge
    if (backend || bridge?.hasListedServerPopupPages?.(worktreeId)) {
      for (const pageId of bridge?.getRegisteredTabs(worktreeId).keys() ?? []) {
        if (backend?.ownsTab(pageId) || bridge?.isListedServerPopupPage?.(pageId)) {
          ids.add(pageId)
        }
      }
      if (backend) {
        for (const tab of this.serveBrowserTabs.listUnstarted(worktreeId)) {
          ids.add(tab.browserPageId)
        }
      }
    }
    if (!backend) {
      for (const tab of runtimeBrowserEngineSessionTabs(worktreeId)) {
        if (tab.browserPageId) {
          ids.add(tab.browserPageId)
        }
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
}
