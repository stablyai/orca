import { GITHUB_EXACT_OPERATION_UNSUPPORTED } from '../../../src/shared/github/work-items/work-item-target'
import { GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE } from '../../../src/shared/git/paths/git-stage-worktree-scope'
import { GITHUB_DESKTOP_UPDATE_REQUIRED } from '../source-control/review/github-operations/github-target-invocation'

/** Which refusal a shared "Update Orca …" line is, so the phone shows its notice; desktop keeps the line. */
export type HostUpdateRefusal = 'github' | 'github-desktop' | 'stage-all'

export function hostUpdateRefusal(message: string | null | undefined): HostUpdateRefusal | null {
  return message === GITHUB_EXACT_OPERATION_UNSUPPORTED
    ? 'github'
    : message === GITHUB_DESKTOP_UPDATE_REQUIRED
      ? 'github-desktop'
      : message === GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE
        ? 'stage-all'
        : null
}
