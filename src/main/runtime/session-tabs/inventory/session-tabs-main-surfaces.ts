import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { OrcaRuntimeWithSyncWindowGraph } from '../../session-graph/session-window-graph'
import { mainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { MainTerminalSurfacesHost } from '../../terminal/surface/main-terminal-surfaces-host'
import type { WorkspaceLayoutReads } from '../../terminal/surface/workspace-layout-stream'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree as TouchMobileSessionTabsForWorktreeMethods } from '../restoration/mobile-session-membership'
import type { PaneStartStatuses } from '../../terminal/surface/pane-start-statuses'
import type { RuntimeSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  paneOfPty,
  type PtyPane,
  type PtyPaneSource,
  type PtyPaneOf
} from '../../terminal/surface/pty-pane-query'

export abstract class RuntimeSessionTabsMainSurfaces extends OrcaRuntimeWithSyncWindowGraph {
  abstract get workspaceLayoutReads(): WorkspaceLayoutReads
  declare protected readonly paneStartStatuses: PaneStartStatuses | null

  protected abstract applyMobileSessionRetirementFences(
    ...args: Parameters<
      TouchMobileSessionTabsForWorktreeMethods['applyMobileSessionRetirementFences']
    >
  ): ReturnType<TouchMobileSessionTabsForWorktreeMethods['applyMobileSessionRetirementFences']>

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

  protected mainPtyIdForPaneKey(paneKey: string): string | null {
    return this.mainSurfaces().ptyIdForPaneKey(paneKey)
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
}
