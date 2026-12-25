import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalSurfaceCloseTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { retireCoordinatorPaneRuns } from '../../orchestration/db/runs/retired-coordinator-runs'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { PtyExitFacts } from './pty-exit-facts'

export type CoordinatorPaneRetirementHost = {
  getExistingDb(): OrchestrationDb | null
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null | undefined
  getLeaves(): Iterable<RuntimeLeafRecord>
}

/** Retires the Runs of a coordinator whose pane ended or closed, as nothing reads them any more. */
export class CoordinatorPaneRetirement {
  constructor(
    private readonly host: CoordinatorPaneRetirementHost,
    private readonly exitFacts: Pick<PtyExitFacts, 'paneHasSuccessorProcess'>
  ) {}

  /** A coordinator terminal that ended with nothing left in its pane: its Runs have no reader. */
  retireExited(
    paneKeys: Iterable<string | null>,
    ptyId: string | null,
    exitIncarnationId: PtyIncarnationId | undefined
  ): void {
    try {
      // A restored terminal can end before anything opened the database its Runs are in.
      const db = this.host.getExistingDb()
      if (!db) {
        return
      }
      for (const paneKey of paneKeys) {
        if (paneKey && !this.exitFacts.paneHasSuccessorProcess(paneKey, ptyId, exitIncarnationId)) {
          retireCoordinatorPaneRuns(db, paneKey)
        }
      }
    } catch (error) {
      // The exit's cleanup goes on: its Runs stay bound, as before this retirement existed.
      console.warn('[orchestration] could not retire an ended terminal from its Runs', error)
    }
  }

  /** The panes a close removes, read before it does: a tab's every leaf, or the one pane. */
  leafIdsClosedBy(worktreeId: string, target: TerminalSurfaceCloseTarget): string[] {
    if (target.kind === 'pane') {
      return [target.leafId]
    }
    const layout = this.host.getWorkspaceSession(worktreeId)?.terminalLayoutsByTabId?.[target.tabId]
    const graphLeafIds = [...this.host.getLeaves()]
      .filter((leaf) => leaf.tabId === target.tabId)
      .map((leaf) => leaf.leafId)
    return [...new Set([...collectLeafIds(layout?.root), ...graphLeafIds])]
  }

  /** A closed pane whose leaf no layout holds any more and no live terminal shows: a slept or
   *  host-lost coordinator closes without an exit, so its close retires its Runs. */
  retireClosedPanes(worktreeId: string, tabId: string, leafIds: readonly string[]): void {
    const layouts = this.host.getWorkspaceSession(worktreeId)?.terminalLayoutsByTabId ?? {}
    const remaining = new Set(
      Object.values(layouts).flatMap((layout) => collectLeafIds(layout?.root))
    )
    const gone = leafIds.filter((leafId) => !remaining.has(leafId))
    // A pane a live terminal still shows retires on that terminal's exit.
    this.retireExited(
      gone.map((leafId) => `${tabId}:${leafId}`),
      null,
      undefined
    )
  }
}
