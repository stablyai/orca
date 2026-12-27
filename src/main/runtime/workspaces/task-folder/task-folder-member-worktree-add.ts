import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { runWorktreeAddWithMissingRegistrationRecovery } from '../../../git/worktrees/creation/worktree-add-missing-registration'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { refuseWslHostWindowsDrivePath } from '../../terminal/launch/wsl-host-windows-drive-guard'

/** Callers register their rollback only after this returns, so a failed add undoes its own checkout and branch. */
export async function addMemberWorktreeOrUndo(args: {
  repoPath: string
  checkoutPath: string
  branch: string
  startPoint: string | undefined
  reuseBranch?: boolean
}): Promise<void> {
  const { repoPath, checkoutPath, branch, startPoint } = args
  await refuseWslHostWindowsDrivePath(repoPath)
  const wslDistro = parseWslUncPath(repoPath)?.distro
  const repoOptions = wslDistro ? { wslDistro } : {}
  const { statPath } = getLocalWorktreePathAccess(repoOptions, checkoutPath)
  if (args.reuseBranch) {
    await addWorktree(repoPath, checkoutPath, branch, undefined, false, false, {
      ...repoOptions,
      checkoutExistingBranch: 'local-only',
      pathProvenAbsent: await isWorktreePathMissing(checkoutPath, statPath)
    })
    return
  }
  await runWorktreeAddWithMissingRegistrationRecovery({
    repoPath,
    worktreePath: checkoutPath,
    branch,
    base: { startPoint },
    addArgs: [
      'worktree',
      'add',
      '--no-track',
      '-b',
      branch,
      '--end-of-options',
      checkoutPath,
      ...(startPoint ? [startPoint] : [])
    ],
    checkoutWorkersArgs: [],
    noCheckout: false,
    noTimeout: true,
    options: {
      ...repoOptions,
      pathProvenAbsent: await isWorktreePathMissing(checkoutPath, statPath)
    }
  })
}
