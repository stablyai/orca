import { isUnsupportedWorktreeListZError } from '../../../../shared/git/worktrees/git-worktree-command-capabilities'
import { parseWorktreeList } from '../../../../shared/git/worktrees/git-worktree-porcelain-parser'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'

export function readWorktreeListPorcelain(options: GitExecOptions, runGit = gitExecFileAsync) {
  const list = async (nulDelimited: boolean) => {
    const args = ['worktree', 'list', '--porcelain']
    if (nulDelimited) {
      args.push('-z')
    }
    const { stdout } = await runGit(args, options)
    return { worktrees: parseWorktreeList(stdout, { nulDelimited }), nulDelimited }
  }
  return withLocalGitCapabilityCacheForExecution(routeLocalGitOptions(options), (capabilities) =>
    capabilities.runWithFallback(
      'worktree-list-z',
      () => list(true),
      () => list(false),
      isUnsupportedWorktreeListZError
    )
  )
}
