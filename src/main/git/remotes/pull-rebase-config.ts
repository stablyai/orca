import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import type { GitCommandRunner } from '#shared/git/remotes/git-effective-upstream'

/** Whether Pull should rebase, honoring branch.<name>.rebase over pull.rebase. */
export async function isPullRebaseConfigured(runGit: GitCommandRunner): Promise<boolean> {
  try {
    const keys = '^(pull|branch\\..*)\\.rebase$'
    const { stdout } = await runGit(['config', '--null', '--get-regexp', keys])
    const branch = stdout.includes('branch.') ? await getGitCurrentBranchName(runGit) : null
    let global: boolean | undefined
    let override: boolean | undefined
    for (const record of stdout.split('\0')) {
      const [key, value] = record.split('\n')
      // A bare key is true. Git also accepts non-boolean rebase modes such as merges.
      const enabled = value === undefined || !/^(?:false|no|off|0+|)$/i.test(value)
      if (key === 'pull.rebase') {
        global = enabled
      }
      if (branch && key === `branch.${branch}.rebase`) {
        override = enabled
      }
    }
    return override ?? global ?? false
  } catch (error) {
    return !(error && typeof error === 'object' && 'code' in error && error.code === 1)
  }
}
