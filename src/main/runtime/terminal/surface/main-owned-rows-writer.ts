// Main writes the session.tabs rows of the workspaces it owns, and empties a workspace's rows once
// its layout is gone (its last tab closed), so no stale row stays listed.

import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ReportedWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import { withMainRowFacts } from '../../session-tabs/layout/main-session-tab-rows'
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
    for (const worktreeId of only ?? [...this.written, ...surfaces.worktreeIds]) {
      if (!surfaces.worktreeIds.has(worktreeId)) {
        if (this.written.delete(worktreeId)) {
          this.empty(worktreeId, held.get(worktreeId))
        }
        continue
      }
      this.write(worktreeId, held.get(worktreeId))
    }
  }

  private write(worktreeId: string, previous: RuntimeMobileSessionTabsSnapshot | undefined): void {
    const report = this.host.viewOf(worktreeId)
    const projected = this.projected(worktreeId, report?.view)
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
    this.written.add(worktreeId)
    if (!previous || !mobileSnapshotUnchanged(previous, next)) {
      this.host.replaceHeldRows(worktreeId, next)
    }
  }

  private empty(worktreeId: string, previous: RuntimeMobileSessionTabsSnapshot | undefined): void {
    if (!previous || previous.tabs.length === 0) {
      return
    }
    const { tabGroupLayout: _layout, ...rest } = previous
    this.host.replaceHeldRows(
      worktreeId,
      this.host.fenceRows({
        ...rest,
        publicationEpoch: this.host.publicationEpoch(previous.publicationEpoch),
        snapshotVersion: previous.snapshotVersion + 1,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabGroups: [],
        tabs: []
      })
    )
  }
}
