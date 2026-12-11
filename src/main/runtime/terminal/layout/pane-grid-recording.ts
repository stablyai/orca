// Persist pane grids once per resize burst so main restarts terminals at their last size; a start's grid fills in until one resizes.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalGrid } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WindowLayoutCommand } from './runtime-layout-apply'

export const PANE_GRID_RECORD_DELAY_MS = 1_000
/** A quit's grid writes never hold the stop longer than this; a grid missed restarts at the default size. */
export const PANE_GRID_FLUSH_BUDGET_MS = 1_000

type ShownPane = { workspace: string; tabId: string; leafId: string }

/** The pane `session` binds to the terminal, or null. */
export function paneShowingTerminal(
  session: WorkspaceSessionState,
  ptyId: string
): ShownPane | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  for (const [workspace, rows] of Object.entries(session.tabsByWorktree ?? {})) {
    for (const row of rows) {
      const bindings = session.terminalLayoutsByTabId?.[row.id]?.ptyIdsByLeafId ?? {}
      const leafId = Object.keys(bindings).find((leaf) => bindings[leaf] === ptyId)
      if (leafId) {
        return { workspace, tabId: row.id, leafId }
      }
    }
  }
  return null
}

/** A cold restore starts at its history's grid; an unmeasured start saves only that, and never over a saved grid. */
export function startGridToRecord(
  coldRestore: { cols?: number; rows?: number } | undefined,
  committed: TerminalGrid,
  unmeasured: boolean
): { grid: TerminalGrid; keepSaved: boolean } | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  if (coldRestore?.cols && coldRestore.rows) {
    return { grid: { cols: coldRestore.cols, rows: coldRestore.rows }, keepSaved: unmeasured }
  }
  return unmeasured ? null : { grid: committed, keepSaved: false }
}

export type PaneGridRecordingPorts = {
  sessions: () => Iterable<WorkspaceSessionState>
  apply: (command: WindowLayoutCommand) => Promise<unknown>
}

type PendingGrid = { grid: TerminalGrid; timer: NodeJS.Timeout; keepSaved: boolean }

export class PaneGridRecorder {
  private readonly pending = new Map<string, PendingGrid>()
  /** Terminals a resize reached: their start grid is stale, whatever order the two arrive in. */
  private readonly resized = new Set<string>()

  constructor(
    private readonly ports: PaneGridRecordingPorts,
    private readonly delayMs = PANE_GRID_RECORD_DELAY_MS
  ) {}

  record(ptyId: string, grid: TerminalGrid): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (grid.cols <= 0 || grid.rows <= 0) {
      return
    }
    this.resized.add(ptyId)
    this.schedule(ptyId, grid, false)
  }

  /** A terminal's starting grid; never replaces a resize. `keepSaved`: a pane's saved grid outranks it. */
  recordStart(ptyId: string, grid: TerminalGrid, keepSaved: boolean): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (grid.cols <= 0 || grid.rows <= 0 || this.resized.has(ptyId)) {
      return
    }
    this.schedule(ptyId, grid, keepSaved)
  }

  /** An exited terminal's id may come back for a new start (cold restore reuses ids). */
  forget(ptyId: string): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    this.resized.delete(ptyId)
  }

  private schedule(ptyId: string, grid: TerminalGrid, keepSaved: boolean): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    clearTimeout(this.pending.get(ptyId)?.timer)
    const timer = setTimeout(() => void this.write(ptyId), this.delayMs)
    timer.unref?.()
    this.pending.set(ptyId, { grid, timer, keepSaved })
  }

  /** Writes every grid still waiting, for a quit's final save, within the budget; null when none waits. */
  flush(budgetMs = PANE_GRID_FLUSH_BUDGET_MS): Promise<void> | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    if (this.pending.size === 0) {
      return null
    }
    let timer: NodeJS.Timeout | undefined
    // A grid that cannot be written must never cost the quit its final save.
    const writes = Promise.all([...this.pending.keys()].map((ptyId) => this.write(ptyId))).then(
      () => {},
      () => {}
    )
    const budget = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budgetMs)
    })
    return Promise.race([writes, budget]).finally(() => clearTimeout(timer))
  }

  private async write(ptyId: string): Promise<void> {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    const entry = this.pending.get(ptyId)
    if (!entry) {
      return
    }
    clearTimeout(entry.timer)
    this.pending.delete(ptyId)
    for (const session of this.ports.sessions()) {
      const pane = paneShowingTerminal(session, ptyId)
      if (pane) {
        const saved = session.terminalLayoutsByTabId?.[pane.tabId]?.lastGridsByLeafId?.[pane.leafId]
        if (entry.keepSaved && saved) {
          return
        }
        // A refusal means the pane went away meanwhile: nothing to remember.
        await this.ports.apply({ type: 'setPaneGrid', ...pane, grid: entry.grid }).catch(() => {})
        return
      }
    }
  }
}
