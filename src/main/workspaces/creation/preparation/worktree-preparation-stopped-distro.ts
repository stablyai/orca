import { findStoppedLinkedWorktreeDistro } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { StartPreparationArgs } from './worktree-preparation-admission-intents'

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

/** Skips `start` while it would start a stopped distro; a later create still has the normal add path. */
export async function prepareUnlessDistroStopped(
  args: StartPreparationArgs,
  start: (args: StartPreparationArgs) => Promise<void>
): Promise<void> {
  if (!(await wouldPreparationWorkStartDistro(args.repoPath, args.options, args.workspaceRoot))) {
    await start(args)
  }
}
