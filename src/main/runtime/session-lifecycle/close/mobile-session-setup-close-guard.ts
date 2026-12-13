import { collectTerminalLayoutPaneLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { MobileSessionTabCloseOptions } from './mobile-session-tab-close-outcome'

type SnapshotRow = {
  type: string
  id: string
  parentTabId?: string
  leafId?: string
  ptyId?: string | null
}

export type PersistedSetupAutoCloseGuard = {
  leafId: string
  ptyId: string
  isPinned?: (parentTabId: string) => boolean
  hasUserDrivenInput?: () => boolean
  hasOtherNonTerminalSurface?: () => boolean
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
  if (
    !stillItsOnlyPane ||
    guard.isPinned(parentTabId) ||
    guard.hasUserDrivenInput?.() ||
    surfaces.size < 1
  ) {
    throw new Error('setup_tab_kept')
  }
}

/**
 * Re-checks the Setup auto-close invariants inside the serialized durable write so a concurrently
 * queued close of the only other tab or a split of the Setup tab cannot slip past the snapshot check.
 */
export function refusePersistedSetupAutoClose(
  guard: PersistedSetupAutoCloseGuard,
  holders: readonly { before: WorkspaceSessionState; after: WorkspaceSessionState }[],
  worktreeId: string,
  tabId: string
): Error | undefined {
  if (guard.isPinned?.(tabId) || guard.hasUserDrivenInput?.()) {
    return new Error('setup_tab_kept')
  }
  let hasOtherSurface = guard.hasOtherNonTerminalSurface?.() === true
  for (const { before, after } of holders) {
    const layout = before.terminalLayoutsByTabId[tabId]
    if (layout) {
      const leafIds = collectTerminalLayoutPaneLeafIds(layout)
      if (leafIds.length > 0 && (leafIds.length !== 1 || leafIds[0] !== guard.leafId)) {
        return new Error('setup_tab_kept')
      }
      const boundPtyId = layout.ptyIdsByLeafId?.[guard.leafId]
      if (boundPtyId != null && boundPtyId !== guard.ptyId) {
        return new Error('setup_tab_kept')
      }
    }
    const row = before.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
    if (row?.ptyId != null && row.ptyId !== guard.ptyId) {
      return new Error('setup_tab_kept')
    }
    if (
      !hasOtherSurface &&
      ((after.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id !== tabId) ||
        (after.unifiedTabs?.[worktreeId] ?? []).some(
          (tab) => !(tab.contentType === 'terminal' && (tab.entityId === tabId || tab.id === tabId))
        ) ||
        (after.browserTabsByWorktree?.[worktreeId]?.length ?? 0) > 0 ||
        (after.openFilesByWorktree?.[worktreeId]?.length ?? 0) > 0)
    ) {
      hasOtherSurface = true
    }
  }
  return hasOtherSurface ? undefined : new Error('setup_tab_kept')
}
