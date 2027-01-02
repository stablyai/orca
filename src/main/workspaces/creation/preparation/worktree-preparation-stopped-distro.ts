import { mayWorktreeWorkStartDistro } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { offlineWslFolderRefusal } from '../../../wsl/host-lifecycle/wsl-offline-project-admission'
import type { StartPreparationArgs } from './worktree-preparation-admission-intents'

/** Background work leaves a location for new worktrees alone in a stopped distro, and in any offline one. */
export async function isWorktreeLocationInBlockedDistro(
  location: string,
  wslDistro?: string
): Promise<boolean> {
  return (
    offlineWslFolderRefusal(location) !== null ||
    (await blockedWslDistroForPath(location, wslDistro)) !== null
  )
}

/** Preparing and discarding checkouts is background work whose Git looks into every linked folder. */
export async function wouldPreparationWorkStartDistro(
  repoPath: string,
  { wslDistro }: { wslDistro?: string },
  workspaceRoot?: string
): Promise<boolean> {
  return (
    (await blockedWslDistroForPath(repoPath, wslDistro)) !== null ||
    (workspaceRoot !== undefined &&
      (await isWorktreeLocationInBlockedDistro(workspaceRoot, wslDistro))) ||
    (await mayWorktreeWorkStartDistro(repoPath, wslDistro)) !== false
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
