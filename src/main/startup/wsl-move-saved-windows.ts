import type { PersistedOwnershipWindowRecord } from '../../shared/window-ownership/window-claim-restore'
import { wslHostsServing } from '../wsl/host-lifecycle/wsl-host-gate'
import { hasWslMoveJournalFiles } from './wsl-move-startup-probe'

/** A quit can come between a move's commit and its windows' save; they still reopen on its projects. */
export async function withMovedProjectsInSavedWindows<T extends PersistedOwnershipWindowRecord>(
  records: readonly T[],
  userDataPath: string
): Promise<readonly T[]> {
  if (
    !wslHostsServing() ||
    !records.some(({ kind }) => kind !== 'main') ||
    !(await hasWslMoveJournalFiles(userDataPath))
  ) {
    return records
  }
  try {
    const { withWslMovedWindowItems } =
      await import('../persistence/moving-wsl-projects/desktop-state/wsl-move-window-items')
    return withWslMovedWindowItems(records, userDataPath)
  } catch (error) {
    console.warn('[wsl-move] Could not point saved windows at their moved projects:', error)
    return records
  }
}
