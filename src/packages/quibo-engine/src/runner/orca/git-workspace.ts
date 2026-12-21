import { EngineError } from '../../contracts'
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

/** The ref a ticket's earlier work lives on, local first, so a relaunch can continue it. */
export async function existingTicketBranch(
  exec: Exec,
  repoPath: string,
  remote: string,
  branch: string
): Promise<string | null> {
  const local = await exec(
    'git',
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
    repoPath
  )
  if (local.code === 0) {
    return branch
  }
  const tracking = `refs/remotes/${remote}/${branch}`
  const fetched = await exec(
    'git',
    ['fetch', remote, `+refs/heads/${branch}:${tracking}`],
    repoPath
  )
  return fetched.code === 0 ? `${remote}/${branch}` : null
}

/** The branch a new checkout ends up on: the ticket's own when earlier work exists. */
export async function onTicketBranch(
  exec: Exec,
  checkout: { path: string; branch: string },
  branch: string,
  earlierWork: string | null
): Promise<string> {
  const made = checkout.branch.replace(/^refs\/heads\//, '')
  // Orca gives a taken branch name a numeric suffix instead of checking it out.
  if (!earlierWork || made === branch) {
    return made
  }
  const git = (...args: string[]) => exec('git', args, checkout.path)
  // Same name as earlierWork when the branch is local: that keeps its commits as they are.
  if ((await git('checkout', '-B', branch, earlierWork)).code !== 0) {
    throw new EngineError('invalid', `the new worktree could not continue ${branch}`)
  }
  // Orca created it a moment ago at earlierWork, so it holds nothing of its own.
  await git('branch', '-D', made)
  return branch
}
