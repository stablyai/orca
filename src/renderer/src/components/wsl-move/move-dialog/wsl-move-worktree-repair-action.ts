/**
 * The move dialog's "Repair" on a `windows-git-worktrees` refusal: main has the WSL host's Git
 * repair the links, then the whole distro is checked again, since the refusal comes from its scope.
 */
import { getWslMoveDialog, openWslMoveDialog } from '../wsl-move-dialog-store'
import {
  reportWslWorktreeRepair,
  reportWslWorktreeRepairThrew
} from './wsl-worktree-repair-feedback'

export async function repairWslMoveWorktrees(distro: string, repoId: string): Promise<void> {
  let recheck: boolean
  try {
    recheck = reportWslWorktreeRepair(
      await window.api.wslMove.repairWindowsGitWorktrees({ distro, repoId })
    )
  } catch {
    reportWslWorktreeRepairThrew()
    return
  }
  const dialog = getWslMoveDialog()
  // Closed or moved on while Git ran: there is nothing to check again.
  if (!recheck || dialog.stage !== 'preview' || dialog.distro !== distro) {
    return
  }
  // Keep what the user picked, and add the repaired repo should it now move.
  await openWslMoveDialog({
    distro,
    only: [...dialog.selected, { kind: 'repo', id: repoId }]
  })
}
