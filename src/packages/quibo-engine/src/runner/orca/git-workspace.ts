import type { Exec } from './orca-cli'

/** Why removing this checkout could lose work; null only when git shows that it cannot. */
export async function unsavedWork(
  exec: Exec,
  workspacePath: string,
  branch: string | null
): Promise<string | null> {
  const git = async (...args: string[]) => {
    const result = await exec('git', args, workspacePath)
    if (result.code !== 0) {
      throw new Error(`git ${args[0]} failed`)
    }
    return result.stdout.trim()
  }
  try {
    const status = ['--porcelain', '--untracked-files=all', '--ignore-submodules=none']
    if (await git('status', ...status)) {
      return 'it has uncommitted changes'
    }
    // Lower case is assume-unchanged, S is skip-worktree: status never reports edits to either.
    if (/^(?:[a-z]|S) /m.test(await git('ls-files', '-v'))) {
      return 'it has files hidden from git status'
    }
    // Their repositories live inside the worktree's git directory and go with it.
    if (/^[ +U]?[0-9a-f]{40}/m.test(await git('submodule', 'status', '--recursive'))) {
      return 'it has checked-out submodules'
    }
    // HEAD may have left the ticket branch, with commits still on it.
    const ticketRef = branch
      ? await git('for-each-ref', '--format=%(refname)', `refs/heads/${branch}`)
      : ''
    const refs = ['HEAD', ...ticketRef.split('\n').filter(Boolean)]
    const unpushed = await git('rev-list', '--count', ...refs, '--not', '--remotes')
    return unpushed === '0' ? null : 'it has unpushed commits'
  } catch {
    return 'git could not check it'
  }
}

export async function pushBranch(
  exec: Exec,
  workspacePath: string,
  remote: string,
  branch: string
): Promise<boolean> {
  const push = await exec('git', ['push', remote, `HEAD:refs/heads/${branch}`], workspacePath)
  return push.code === 0
}
