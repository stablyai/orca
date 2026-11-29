// Main writes the session.tabs rows of the workspaces it owns, and empties a workspace's rows once
// its layout is gone (its last tab closed), so no stale row stays listed.

import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ReportedWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import {
  withMainRowFacts,
  type MainSessionTabRows
} from '../../session-tabs/layout/main-session-tab-rows'
import { mobileSnapshotUnchanged } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import type { MainTerminalSurfaces, TerminalSurfaceIndex } from './terminal-surface-index'

type ProjectedRows = (
  worktreeId: string,
  view: ReportedWorkspaceView | undefined
) => ReturnType<TerminalSurfaceIndex['lastSessionTabsOf']>

export class MainOwnedRowsWriter {
  /** Workspaces whose held rows main wrote. */
  private readonly written = new Set<string>()

  constructor(
    private readonly host: MainTerminalSurfacesHost,
    private readonly projected: ProjectedRows
  ) {}

  refresh(surfaces: MainTerminalSurfaces, only?: Iterable<string>): void {
    const held = this.host.heldRows()
    for (const worktreeId of only ?? new Set([...this.written, ...surfaces.worktreeIds])) {
      if (surfaces.worktreeIds.has(worktreeId)) {
        this.write(worktreeId, held.get(worktreeId))
      } else if (this.written.delete(worktreeId)) {
        // Main holds no layout for it now (its last tab closed): no closed row may stay listed.
        this.write(worktreeId, held.get(worktreeId), emptyRows(worktreeId))
      }
    }
  }

  private write(
    worktreeId: string,
    previous: RuntimeMobileSessionTabsSnapshot | undefined,
    dropped?: MainSessionTabRows
  ): void {
    const report = this.host.viewOf(worktreeId)
    const projected = dropped ?? this.projected(worktreeId, report?.view)
    if (!projected || (!previous && projected.tabs.length === 0)) {
      return
    }
    const rows = withMainRowFacts(projected, {
      windowView: report?.fromWindow ? report.view : null,
      held: previous,
      keepsRuntimePage: (row) => !!previous && this.host.keepsRuntimePage(previous, row)
    })
    const instanceId = this.host.worktreeInstanceId(worktreeId)
    const next = this.host.fenceRows({
      ...rows,
      worktree: worktreeId,
      ...(instanceId ? { worktreeInstanceId: instanceId } : {}),
      publicationEpoch: this.host.publicationEpoch(previous?.publicationEpoch),
      snapshotVersion: (previous?.snapshotVersion ?? 0) + 1,
      ...(previous?.retiredTerminalSurfaces
        ? { retiredTerminalSurfaces: previous.retiredTerminalSurfaces }
        : {})
    })
    // A new publisher (window attached, reloaded or closed) re-stamps rows whose content is the same.
    if (!dropped) {
      this.written.add(worktreeId)
    }
    if (!previous || !mobileSnapshotUnchanged(previous, next)) {
      this.host.replaceHeldRows(worktreeId, next)
    }
  }
}

/** A workspace with no layout: only runtime pages it never listed keep a row. */
function emptyRows(worktreeId: string): MainSessionTabRows {
  return {
    worktree: worktreeId,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabGroups: [],
    tabs: []
  }
}
