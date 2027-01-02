import type { Translate } from '@/i18n/use-translate'
import type { WslDriveProjectWorktreeRepairRequest } from '#shared/wsl-move/wsl-worktree-repair-types'
import {
  reportWslWorktreeRepair,
  reportWslWorktreeRepairThrew
} from '../wsl-move/move-dialog/wsl-worktree-repair-feedback'
import { noteLeftByRepair } from './wsl-worktrees-in-distro'

/** One click on Repair, and what it tells the user. True when the links may have changed. */
export async function repairWslDriveWorktrees(
  request: WslDriveProjectWorktreeRepairRequest,
  t: Translate,
  isOnWindows = false
): Promise<boolean> {
  try {
    const result = await window.api.wslDriveProject.repairWorktrees(request)
    if (result.outcome === 'repaired') {
      noteLeftByRepair(request.projectId, result.skipped ?? [])
    }
    return reportWslWorktreeRepair(result, t, isOnWindows)
  } catch {
    reportWslWorktreeRepairThrew(t)
    return false
  }
}
