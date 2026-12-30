import { promises as fsPromises } from 'node:fs'
import { join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { PRIVATE_DIR_MODE } from '../../endpoint/publication/daemon-private-file-modes'

const UNREADABLE_DIR_NAME = 'unreadable'

/**
 * Moves the files a save starts over into a folder that goes with the tab's history, all or none.
 * The first set stays; later ones are overwritten. Returns how to put the files back.
 */
export async function setUnreadableTerminalHistoryAside(
  sessionDir: string,
  names: readonly string[]
): Promise<() => Promise<void>> {
  const asideDir = join(sessionDir, UNREADABLE_DIR_NAME)
  // Left empty by a crash, or not empty and then kept.
  await fsPromises.rmdir(asideDir).catch(() => {})
  try {
    await fsPromises.mkdir(asideDir, { mode: PRIVATE_DIR_MODE })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return async () => {}
    }
    throw error
  }
  const moved: string[] = []
  const putBack = async (): Promise<void> => {
    for (const name of moved) {
      await renameFileWithWindowsRetryAsync(join(asideDir, name), join(sessionDir, name))
    }
    await fsPromises.rmdir(asideDir).catch(() => {})
  }
  try {
    for (const name of names) {
      try {
        await renameFileWithWindowsRetryAsync(join(sessionDir, name), join(asideDir, name))
        moved.push(name)
      } catch (error) {
        if (!isFileMissing(error)) {
          throw error
        }
      }
    }
  } catch (error) {
    await putBack()
    throw error
  }
  if (moved.length === 0) {
    await putBack()
  }
  return putBack
}
