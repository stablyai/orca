import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'

// HEAD or its short form @, alone or with steps back such as ~2 and ^.
const HEAD_REVISION = /^(?:HEAD|@)((?:[~^]\d*)*)$/

async function readCallerWorktree(cwd: string, client: RuntimeClient) {
  try {
    const worktree = await resolveCurrentWorktreeSelector(cwd, client)
    return (await client.call('worktree.show', { worktree })).result.worktree
  } catch (error) {
    // Run outside of any Git workspace.
    if (error instanceof RuntimeClientError && error.code === 'selector_not_found') {
      return undefined
    }
    throw error
  }
}

/**
 * HEAD is the commit of the folder a command runs in. The host looks refs up in the project's main checkout, where HEAD
 * is another commit, so it gets the branch or commit of the caller's own workspace instead.
 */
export async function resolveCallerHeadBaseBranch(
  baseBranch: string | undefined,
  repo: string | undefined,
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  const steps = baseBranch && HEAD_REVISION.exec(baseBranch)?.[1]
  const caller =
    steps === undefined || client.isRemote ? undefined : await readCallerWorktree(cwd, client)
  // In another project HEAD can only be that project's own.
  if (
    !caller ||
    (repo && (await client.call('repo.show', { repo })).result.repo.id !== caller.repoId)
  ) {
    return baseBranch
  }
  const branch = caller.branch?.replace(/^refs\/heads\//, '')
  return !steps && branch ? branch : `${caller.head}${steps}`
}
