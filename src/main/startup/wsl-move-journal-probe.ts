import { readdir } from 'node:fs/promises'
import { wslMoveJournalDirectory } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { isFileMissing } from '#shared/errors/errno-code'

export async function hasDirectoryEntriesOrError(dirPath: string): Promise<boolean> {
  try {
    return (await readdir(dirPath)).length > 0
  } catch (error) {
    // Missing folder means no persisted move work; keep unreadable errors fail-closed.
    return !isFileMissing(error)
  }
}

/** True when any persisted WSL move journal files exist (or the folder cannot be probed). */
export function hasWslMoveJournalFiles(userDataPath: string): Promise<boolean> {
  return hasDirectoryEntriesOrError(wslMoveJournalDirectory(userDataPath))
}
