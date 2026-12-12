import type { MobileSessionTabCloseOptions } from './mobile-session-tab-close-outcome'

type SnapshotRow = {
  type: string
  id: string
  parentTabId?: string
  leafId?: string
  ptyId?: string | null
}

/**
 * Refuses at the close decision, after the snapshot refresh: a Setup tab whose observed pane is no
 * longer its one pane, or that got pinned or left alone, stays.
 */
export function assertSetupTabMayClose(
  options: Pick<MobileSessionTabCloseOptions, 'autoCloseSetup'>,
  rows: readonly SnapshotRow[],
  parentTabId: string
): void {
  const guard = options.autoCloseSetup
  if (!guard) {
    return
  }
  const panes = rows.filter((row) => row.type === 'terminal' && row.parentTabId === parentTabId)
  const [only] = panes
  const stillItsOnlyPane =
    panes.length === 1 &&
    only?.leafId === guard.leafId &&
    (only.ptyId == null || only.ptyId === guard.ptyId)
  const surfaces = new Set(rows.map((row) => (row.type === 'terminal' ? row.parentTabId : row.id)))
  surfaces.delete(parentTabId)
  if (!stillItsOnlyPane || guard.isPinned(parentTabId) || surfaces.size < 1) {
    throw new Error('setup_tab_kept')
  }
}
