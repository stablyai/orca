import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { type RemoveWorktreeOptions, gitExecOptions } from '../worktree-operation-options'

const SETTLE_ROUNDS = 5
const SETTLE_MS = 250
// A smudge filter that never ends must not keep the deletion and its slot open.
const RESTORE_TIMEOUT_MS = 5 * 60_000
const LISTING_MAX_BUFFER = 64 * 1024 * 1024

const IGNORED_FILES_NOTE = 'Ignored files such as .env or build folders may already be deleted.'
const RESTORED_NOTE = `Orca put back the committed version of the files that Git tracks. Changes saved during the deletion may be lost. ${IGNORED_FILES_NOTE}`
export const NOT_RESTORED_NOTE = `Some files were already deleted and Orca could not put all of them back. ${IGNORED_FILES_NOTE}`
export const FORCED_HALF_DELETE_NOTE =
  'Some files may already be deleted, including uncommitted changes. Orca does not put them back.'

/**
 * Puts back the tracked files a failed or interrupted deletion removed, so the checkout is clean for the next
 * try, and says whether all of them are back; files inside submodules are not covered. `checkout-index` without
 * force never replaces a file that exists.
 */
export async function restoreHalfDeletedCheckout(
  root: string,
  expectedMarker: string | undefined,
  options: RemoveWorktreeOptions
): Promise<{ restored: boolean; note: string }> {
  const deadline = AbortSignal.timeout(RESTORE_TIMEOUT_MS)
  const signal = options.checkoutDeleteSignal
    ? AbortSignal.any([options.checkoutDeleteSignal, deadline])
    : deadline
  const execution = {
    ...gitExecOptions(root, { ...options, signal }),
    env: { ...process.env, GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root },
    admissionExempt: true as const
  }
  try {
    signal.throwIfAborted()
    for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
      const marker = await readCheckoutMarkerState(root, options)
      if (marker.kind !== 'file' || marker.identity !== expectedMarker) {
        return { restored: false, note: NOT_RESTORED_NOTE }
      }
      const { stdout } = await gitExecFileAsync(['ls-files', '--deleted', '-v', '-z'], execution)
      const rows = stdout.split('\0').filter(Boolean)
      const missing = rows.filter((row) => !isAssumeUnchanged(row))
      if (missing.length === 0) {
        const hidden = [...rows.map(rowPath), ...(await missingSkipWorktreeFiles(root, execution))]
        if (hidden.length === 0) {
          return { restored: true, note: RESTORED_NOTE }
        }
        console.warn(`[git] files with hidden changes not put back in ${root}`, hidden)
        return { restored: false, note: NOT_RESTORED_NOTE }
      }
      await gitExecFileAsync(
        ['-c', 'core.longPaths=true', 'checkout-index', '--quiet', '-z', '--stdin'],
        { ...execution, stdin: missing.map((row) => `${rowPath(row)}\0`).join('') }
      )
      // The failed recursive delete can still be removing siblings.
      await delay(SETTLE_MS, undefined, { signal })
    }
  } catch (error) {
    console.warn(`[git] could not restore the half-deleted worktree ${root}`, error)
  }
  return { restored: false, note: NOT_RESTORED_NOTE }
}

const rowPath = (row: string): string => row.slice(2)

// Git hides edits in assume-unchanged and skip-worktree files, so the committed version could pass for the user's.
const isAssumeUnchanged = (row: string): boolean => row[0] !== row[0].toUpperCase()

/** `--deleted` leaves these out. In a sparse checkout they are meant to be missing, and Git shows edits in those that exist. */
async function missingSkipWorktreeFiles(
  root: string,
  execution: GitExecOptions
): Promise<string[]> {
  const sparse = await gitExecFileAsync(
    ['config', '--type=bool', '--default=false', '--get', 'core.sparseCheckout'],
    execution
  )
  if (sparse.stdout.trim() === 'true') {
    return []
  }
  const { stdout } = await gitExecFileAsync(['ls-files', '-v', '-z'], {
    ...execution,
    maxBuffer: LISTING_MAX_BUFFER
  })
  const missing: string[] = []
  for (const row of stdout.split('\0')) {
    if (/^s /i.test(row) && (await isWorktreePathMissing(join(root, rowPath(row))))) {
      missing.push(rowPath(row))
    }
  }
  return missing
}
