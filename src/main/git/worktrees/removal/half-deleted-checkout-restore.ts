import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { type RemoveWorktreeOptions, gitExecOptions } from '../worktree-operation-options'

const RESTORE_PASSES = 5
const RESTORE_SETTLE_MS = 250

/**
 * Puts back the tracked files a failed deletion removed, so the checkout is clean again for the next try.
 * `checkout-index` without force never replaces a file that exists.
 */
export async function restoreHalfDeletedCheckout(
  root: string,
  expectedMarker: string | undefined,
  options: RemoveWorktreeOptions
): Promise<void> {
  const signal = options.checkoutDeleteSignal
  const execution = {
    ...gitExecOptions(root, { ...options, signal }),
    env: { ...process.env, GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root },
    admissionExempt: true as const
  }
  try {
    signal?.throwIfAborted()
    const marker = await readCheckoutMarkerState(root, options)
    if (marker.kind !== 'file' || marker.identity !== expectedMarker) {
      return
    }
    for (let pass = 0; pass < RESTORE_PASSES; pass += 1) {
      const { stdout } = await gitExecFileAsync(['ls-files', '--deleted', '-z'], execution)
      if (!stdout) {
        return
      }
      await gitExecFileAsync(
        ['-c', 'core.longPaths=true', 'checkout-index', '--quiet', '-z', '--stdin'],
        { ...execution, stdin: stdout }
      )
      // The failed recursive delete can still be removing siblings.
      await delay(RESTORE_SETTLE_MS, undefined, { signal })
    }
  } catch (error) {
    console.warn(`[git] could not restore the half-deleted worktree ${root}`, error)
  }
}
