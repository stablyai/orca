import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { runWorktreeAddWithMissingRegistrationRecovery } from '../../../git/worktrees/creation/worktree-add-missing-registration'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { refuseWslHostWindowsDrivePath } from '../../terminal/launch/wsl-host-windows-drive-guard'

/** Resolves to a warning when only the member's checkout hook failed. */
export async function addMemberWorktree(args: {
  repoPath: string
  checkoutPath: string
  branch: string
  startPoint: string | undefined
}): Promise<string | undefined> {
  const { repoPath, checkoutPath, branch, startPoint } = args
  await refuseWslHostWindowsDrivePath(repoPath)
  const wslDistro = parseWslUncPath(repoPath)?.distro
  const repoOptions = wslDistro ? { wslDistro } : {}
  const { statPath } = getLocalWorktreePathAccess(repoOptions, checkoutPath)
  return runWorktreeAddWithMissingRegistrationRecovery({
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
