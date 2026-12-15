import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import { wslMoveJournalDirectory } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'

const WSL_MOVE_SLEPT_SPOOL_DIR_NAME = 'wsl-move-slept-scrollback'

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function hasDirectoryEntriesOrError(dirPath: string): Promise<boolean> {
  try {
    return (await readdir(dirPath)).length > 0
  } catch (error) {
    // Missing folder means no persisted move work; keep unreadable errors fail-closed.
    return !isEnoentError(error)
  }
}

/** True when any persisted WSL move journal files exist (or the folder cannot be probed). */
export function hasWslMoveJournalFiles(userDataPath: string): Promise<boolean> {
  return hasDirectoryEntriesOrError(wslMoveJournalDirectory(userDataPath))
}

/** True when WSL move startup has retained rows, journals, or slept spools to process. */
export async function hasWslMoveStartupWork(userDataPath: string, store: Store): Promise<boolean> {
  if (
    store.getRepos().some((repo) => Boolean(repo.orcadRetained)) ||
    store.getFolderWorkspaces().some((workspace) => Boolean(workspace.orcadRetained))
  ) {
    return true
  }
  const [hasJournals, hasSleptSpools] = await Promise.all([
    hasWslMoveJournalFiles(userDataPath),
    hasDirectoryEntriesOrError(join(userDataPath, WSL_MOVE_SLEPT_SPOOL_DIR_NAME))
  ])
  return hasJournals || hasSleptSpools
}

/** Starts WSL move startup only when retained rows, journals, or slept spools exist. */
export async function startWslMoveStartupIfNeeded(
  userDataPath: string,
  store: Store
): Promise<void> {
  if (!(await hasWslMoveStartupWork(userDataPath, store))) {
    return
  }
  const { startWslMoveStartupInMain } =
    await import('../persistence/moving-wsl-projects/startup/wsl-move-main-startup')
  await startWslMoveStartupInMain(userDataPath, store)
}
