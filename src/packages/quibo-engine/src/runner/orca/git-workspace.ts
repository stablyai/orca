import { EngineError, type RunRequest } from '../../contracts'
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

/** Null once the remote branch has HEAD; otherwise everything the failed push printed. */
export async function pushBranch(
  exec: Exec,
  workspacePath: string,
  remote: string,
  branch: string
): Promise<string | null> {
  const ref = `refs/heads/${branch}`
  const push = await exec('git', ['push', remote, `HEAD:${ref}`], workspacePath)
  if (push.code === 0 || (await remoteHasHead(exec, workspacePath, remote, ref))) {
    return null
  }
  const printed = [push.stdout, push.stderr ?? '']
  if (push.code === null) {
    printed.push('git push did not finish: it timed out, was killed or printed too much')
  }
  return printed.filter((text) => text.trim()).join('\n') || `git push failed (exit ${push.code})`
}

export async function headCommit(exec: Exec, workspacePath: string): Promise<string | null> {
  const { code, stdout } = await exec('git', ['rev-parse', '--verify', 'HEAD'], workspacePath)
  const commit = stdout.trim()
  return code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null
}

/** A push can fail after the remote took it, or when the agent had already pushed. */
async function remoteHasHead(
  exec: Exec,
  workspacePath: string,
  remote: string,
  ref: string
): Promise<boolean> {
  const head = await exec('git', ['rev-parse', '--verify', 'HEAD'], workspacePath)
  const listed = await exec('git', ['ls-remote', remote, ref], workspacePath)
  if (head.code !== 0 || listed.code !== 0) {
    return false
  }
  // ls-remote matches the end of a ref, so other refs can be listed too.
  return listed.stdout.split(/\r?\n/).includes(`${head.stdout.trim()}\t${ref}`)
}

/** Brings in commits that others pushed to the ticket branch, or the agent works on an old copy. */
export async function catchUpWithRemote(
  exec: Exec,
  workspacePath: string,
  remote: string,
  branch: string,
  { round }: Pick<RunRequest, 'round'>
): Promise<void> {
  // Only workflows with step kinds count rounds; the others work as they always have.
  if (!round) {
    return
  }
  const git = (...args: string[]) => exec('git', args, workspacePath)
  const tracking = `refs/remotes/${remote}/${branch}`
  const fetched = await git('fetch', remote, `+refs/heads/${branch}:${tracking}`)
  // Not pushed yet, or offline: then the push after the run says so.
  if (fetched.code !== 0 || (await git('merge', '--no-edit', tracking)).code === 0) {
    return
  }
  await git('merge', '--abort')
  throw new EngineError('invalid', `the commits pushed to ${branch} could not be merged in`)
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
