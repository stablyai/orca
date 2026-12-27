import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { type RemoveWorktreeOptions, gitExecOptions } from '../worktree-operation-options'

const SETTLE_ROUNDS = 5
const SETTLE_MS = 250

const IGNORED_FILES_NOTE = 'Ignored files such as .env or build folders may already be deleted.'
const RESTORED_NOTE = `Orca put back the files that Git tracks. ${IGNORED_FILES_NOTE}`
const NOT_RESTORED_NOTE = `Some files were already deleted and Orca could not put all of them back. ${IGNORED_FILES_NOTE}`
export const FORCED_HALF_DELETE_NOTE =
  'Some files may already be deleted, including uncommitted changes. Orca does not put them back.'

/**
 * Puts back the tracked files a failed deletion removed, so the checkout is clean for the next try, and
 * says what is back. `checkout-index` without force never replaces a file that exists.
 */
export async function restoreHalfDeletedCheckout(
  root: string,
  expectedMarker: string | undefined,
  options: RemoveWorktreeOptions
): Promise<string> {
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
      return NOT_RESTORED_NOTE
    }
    for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
      const { stdout } = await gitExecFileAsync(['ls-files', '--deleted', '-v', '-z'], execution)
      const rows = stdout.split('\0').filter(Boolean)
      // Lowercase marks assume-unchanged: Git hid any edit in it, so its committed version could pass for the user's.
      const missing = rows.filter((row) => row[0] === row[0].toUpperCase())
      if (missing.length === 0) {
        if (rows.length > 0) {
          console.warn(
            `[git] assume-unchanged files not put back in ${root}`,
            rows.map((row) => row.slice(2))
          )
        }
        return rows.length > 0 ? NOT_RESTORED_NOTE : RESTORED_NOTE
      }
      await gitExecFileAsync(
        ['-c', 'core.longPaths=true', 'checkout-index', '--quiet', '-z', '--stdin'],
        { ...execution, stdin: missing.map((row) => `${row.slice(2)}\0`).join('') }
      )
      // The failed recursive delete can still be removing siblings.
      await delay(SETTLE_MS, undefined, { signal })
    }
  } catch (error) {
    console.warn(`[git] could not restore the half-deleted worktree ${root}`, error)
  }
  return NOT_RESTORED_NOTE
}
