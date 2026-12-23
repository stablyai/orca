import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import { assertWorktreeCleanForRemoval } from '../../../git/worktrees/removal/worktree-removal-preflight'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'

function valueOf<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') {
    throw result.reason
  }
  return result.value
}

export type RegisteredWorktreeRemovalReads = {
  worktrees: readonly GitWorktreeInfo[]
  /** Throws the read's own refusal, so the caller keeps deciding in order: listing, lock, identity, submodules. */
  guard: () => AcceptedCheckoutGuard
  /** Set when a forced removal's submodule check already ran. */
  forcedCheck?: () => void
}

/** The preflight's independent reads. In WSL each is a wsl.exe start, so they overlap. */
export async function readRegisteredWorktreeForRemoval(args: {
  repoPath: string
  worktreePath: string
  force: boolean
  discardSubmoduleWork: boolean
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  accepted?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  prelistedWorktrees?: readonly GitWorktreeInfo[]
}): Promise<RegisteredWorktreeRemovalReads> {
  const { repoPath, worktreePath, localOptions, hasLocalOptions } = args
  const checksForced = args.force && !usesNativeWindowsRemoval(worktreePath, localOptions)
  const [worktrees, guard, forcedCheck] = await Promise.allSettled([
    args.prelistedWorktrees ??
      (hasLocalOptions
        ? listWorktreesStrict(repoPath, localOptions)
        : listWorktreesStrict(repoPath)),
    captureAcceptedCheckoutGuard(
      worktreePath,
      { ...localOptions, recognizeAnnexLink: true },
      args.accepted
    ),
    checksForced
      ? assertWorktreeCleanForRemoval(worktreePath, true, {
          ...(hasLocalOptions ? localOptions : {}),
          ...(args.discardSubmoduleWork ? { discardSubmoduleWork: true } : {})
        })
      : undefined
  ])
  return {
    worktrees: valueOf(worktrees),
    guard: () => valueOf(guard),
    ...(checksForced ? { forcedCheck: () => valueOf(forcedCheck) } : {})
  }
}
