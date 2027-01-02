import { runProcess } from '@orca/process-host'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { CliRepoTarget } from './worktree-project-target'

// HEAD or its short form @, alone or as the start of a revision such as HEAD~2.
const HEAD_REVISION = /^(?:HEAD|@)(?:$|[~^@{])/

async function readGit(cwd: string, ...args: string[]): Promise<string | undefined> {
  const { code, stdout } = await runProcess({ program: 'git', args, cwd })
  return code === 0 ? stdout.trim() : undefined
}

async function isCallerInProject(
  target: Partial<CliRepoTarget>,
  cwd: string,
  client: RuntimeClient
): Promise<boolean> {
  try {
    const selector = await resolveCurrentWorktreeSelector(cwd, client)
    const { worktree } = (await client.call('worktree.show', { worktree: selector })).result
    if (!target.repo) {
      return true
    }
    const { repo } = (
      await client.call('repo.show', {
        repo: target.repo,
        repoHostId: normalizeExecutionHostId(target.repoHostId) ?? undefined
      })
    ).result
    return (
      repo.id === worktree.repoId &&
      getRepoExecutionHostId(repo) === (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)
    )
  } catch (error) {
    // No Git workspace here, or a project that the creation itself will refuse.
    if (error instanceof RuntimeClientError && error.code.startsWith('selector_')) {
      return false
    }
    throw error
  }
}

/**
 * HEAD is the commit of the folder a command runs in. The host looks refs up in the project's main checkout, where HEAD
 * is another commit, so it gets the caller's own branch or commit instead. In another project HEAD stays that project's.
 *
 * Git answers here, not the host: its list of workspaces may be older than the caller's last commit.
 */
export async function resolveCallerHeadBaseBranch(
  baseBranch: string | undefined,
  target: Partial<CliRepoTarget>,
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  if (
    !baseBranch ||
    !HEAD_REVISION.test(baseBranch) ||
    client.isRemote ||
    !(await isCallerInProject(target, cwd, client))
  ) {
    return baseBranch
  }
  const isHeadItself = baseBranch === 'HEAD' || baseBranch === '@'
  return (
    (isHeadItself ? await readGit(cwd, 'symbolic-ref', '--quiet', 'HEAD') : undefined) ??
    (await readGit(cwd, 'rev-parse', '--verify', '--quiet', `${baseBranch}^{commit}`)) ??
    baseBranch
  )
}
