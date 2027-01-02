import { BoundedMap } from '#shared/collections/bounded-map'
import { findExistingWorktreeSymlinkPaths } from '../../git/worktrees/content-paths/worktree-symlink-detection'
import {
  WorktreeStatusRefusal,
  assertWorktreeCleanForRemoval
} from '../../git/worktrees/removal/worktree-removal-preflight'
import type { LocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { ensureCheckoutDeletable } from '../../filesystem/undeletable-folder'
import { removalPreflightError } from './registered-local-worktree-preflight'

type UnshownChangesCheck = {
  path: string
  linkedPaths: readonly string[]
  options: LocalProjectWorktreeGitOptions
  /** Names this exact checkout; without its marker identity a replacement could inherit the rows. */
  checkoutKey: string | undefined
}

// Status rows a failed archive script left in a checkout that was clean before it ran.
const failedScriptRows = new BoundedMap<string, ReadonlySet<string>>({ maxEntries: 32 })

async function assertOnlyShownChanges(
  { path, linkedPaths, options }: UnshownChangesCheck,
  toleratedRows?: ReadonlySet<string>
): Promise<void> {
  await assertWorktreeCleanForRemoval(path, false, {
    ...options,
    // As the sheet's own status read: it hides a link wherever it points.
    ignoredUntrackedPaths: await findExistingWorktreeSymlinkPaths(path, linkedPaths, options),
    onlyShownChanges: true,
    toleratedRows
  })
}

/** For a delete whose confirm showed no changes; the forced removal still checks submodule work. */
export async function assertNoUnshownChanges(
  check: UnshownChangesCheck,
  /** The person accepted the archive script's failure, so what that run left behind may go. */
  allowFailedScriptChanges: boolean,
  /** An archive script that runs next may still unmount a drive. */
  archiveRunsNext: boolean
): Promise<void> {
  try {
    if (!archiveRunsNext) {
      await ensureCheckoutDeletable(check.path, { skipFolders: true })
    }
    await assertOnlyShownChanges(
      check,
      allowFailedScriptChanges && check.checkoutKey
        ? failedScriptRows.get(check.checkoutKey)
        : undefined
    )
  } catch (error) {
    throw removalPreflightError(error, check.path, { force: false, beforeArchiveHook: true })
  }
}

/** Never throws: an unreadable status only means that the retry is refused. */
export async function rememberFailedScriptChanges(check: UnshownChangesCheck): Promise<void> {
  if (!check.checkoutKey) {
    return
  }
  failedScriptRows.delete(check.checkoutKey)
  try {
    await assertOnlyShownChanges(check)
  } catch (error) {
    if (error instanceof WorktreeStatusRefusal && error.rows) {
      failedScriptRows.set(check.checkoutKey, new Set(error.rows))
    }
  }
}

export function forgetFailedScriptChanges({ checkoutKey }: UnshownChangesCheck): void {
  if (checkoutKey) {
    failedScriptRows.delete(checkoutKey)
  }
}
