import { findStoppedLinkedWorktreeDistro } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

/** Preparing and discarding checkouts is background work whose Git looks into every linked folder. */
export async function wouldPreparationWorkStartDistro(
  repoPath: string,
  { wslDistro }: { wslDistro?: string },
  workspaceRoot?: string
): Promise<boolean> {
  return (
    (await blockedWslDistroForPath(repoPath, wslDistro)) !== null ||
    (workspaceRoot !== undefined &&
      (await blockedWslDistroForPath(workspaceRoot, wslDistro)) !== null) ||
    (await findStoppedLinkedWorktreeDistro(repoPath, wslDistro)) !== null
  )
}
