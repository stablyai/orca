import type { ComputerAppQuery } from '../../shared/computer/computer-use-runtime-types'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { getBrowserWorktreeSelector } from '../workspace-selection/workspace-selector'

export type ComputerCliTarget = {
  session?: string
  worktree?: string
  app: ComputerAppQuery
}

export async function getComputerCommandTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<ComputerCliTarget> {
  const app = getRequiredStringFlag(flags, 'app')
  // A blank --session (an unset variable) must fail, not act on the caller's worktree.
  const session = getPresentNonBlankStringFlag(flags, 'session')
  const worktree = getPresentNonBlankStringFlag(flags, 'worktree')
  if (session && worktree) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Computer-use targeting accepts either --session or --worktree, not both'
    )
  }
  if (session) {
    return { session, app }
  }
  return {
    app,
    worktree: await getBrowserWorktreeSelector(flags, cwd, client)
  }
}
