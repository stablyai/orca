import type { MobileSessionTabCloseOptions } from './mobile-session-tab-close-outcome'

/** Refuses at the close decision, after the snapshot refresh: a Setup tab that got split, pinned or left alone stays. */
export function assertSetupTabMayClose(
  options: MobileSessionTabCloseOptions,
  rows: readonly { type: string; id: string; parentTabId?: string }[],
  parentTabId: string,
  closesWholeTab: boolean
): void {
  const guard = options.autoCloseSetup
  if (!guard) {
    return
  }
  const surfaces = new Set(rows.map((row) => (row.type === 'terminal' ? row.parentTabId : row.id)))
  surfaces.delete(parentTabId)
  if (!closesWholeTab || guard.isPinned(parentTabId) || surfaces.size < 1) {
    throw new Error('setup_tab_kept')
  }
}
