import { translate } from '@/i18n/i18n'
import { errorMessage } from '#shared/errors/error-message'
import { isArchiveHookChangedError } from '#shared/worktree/removal/archive-hook-removal-gate'

export function getArchiveHookChangedKeptError(): string {
  return translate(
    'worktree.archiveTrust.changedKept',
    "Archive script didn't run: orca.yaml changed after you approved it. The workspace was kept. Delete it again to review the new script."
  )
}

function keptWhenArchiveHookChanged(error: unknown): unknown {
  return isArchiveHookChangedError(errorMessage(error))
    ? new Error(getArchiveHookChangedKeptError(), { cause: error })
    : error
}

/** Asks about a changed archive script once; a second change ends the delete, so this cannot loop. */
export async function askOnceMoreWhenArchiveHookChanged<T>(
  attempt: (changedSinceApproval: boolean) => Promise<T>,
  canAskAgain: boolean
): Promise<T> {
  try {
    return await attempt(false)
  } catch (error) {
    if (!canAskAgain || !isArchiveHookChangedError(errorMessage(error))) {
      throw keptWhenArchiveHookChanged(error)
    }
  }
  try {
    return await attempt(true)
  } catch (error) {
    throw keptWhenArchiveHookChanged(error)
  }
}
