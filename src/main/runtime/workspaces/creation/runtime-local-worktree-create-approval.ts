import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

/** A trusted create's approval of the Git write it owes, asked again after each of its waits: the
 *  plugin hook, naming and the base refresh first, then the prepared checkout's and the base's
 *  resolution. A throw refuses the write, so a caller refused or ended meanwhile gets no workspace. */
export function localWorktreeCreateApproval(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'beforeEffect' | 'signal'>,
  gitOptions: LocalGitExecOptions
) {
  const assertApproved = (): void => {
    request.beforeEffect?.()
    request.signal?.throwIfAborted()
  }
  return {
    assertApproved,
    /** The create's own Git options for the plain add, whose commands each ask again after admission
     *  and right before they start, a base resolved in between. */
    gatedOptions:
      request.beforeEffect || request.signal
        ? {
            ...gitOptions,
            canStart: () => {
              assertApproved()
              return gitOptions.canStart?.() ?? true
            }
          }
        : gitOptions
  }
}
