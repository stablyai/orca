import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isPermissionError } from '../../../filesystem/permission-errors'
import {
  removeFileWithWindowsRetry,
  removeFileWithWindowsRetryAsync,
  renameFileWithWindowsRetry,
  renameFileWithWindowsRetryAsync
} from '../../../../shared/file-write/windows-retry-file-operations'

/** Windows permits renaming a running executable aside so a new build can take its path. */
export function getLockedExecutableAsidePath(targetPath: string): string {
  return `${targetPath}.old`
}

export function renameOverLockedTarget(
  tmpPath: string,
  targetPath: string,
  moveLockedTargetAside: boolean
): void {
  try {
    // A scanner's momentary lock is not a running executable: retry before moving anything aside.
    renameFileWithWindowsRetry(tmpPath, targetPath)
  } catch (error) {
    if (!moveLockedTargetAside || !isPermissionError(error)) {
      throw error
    }
    const asidePath = getLockedExecutableAsidePath(targetPath)
    removeFileWithWindowsRetry(asidePath)
    renameFileWithWindowsRetry(targetPath, asidePath)
    try {
      renameFileWithWindowsRetry(tmpPath, targetPath)
    } catch (placeError) {
      // Put the running copy back so the registered command never points at a missing file.
      if (!existsSync(targetPath)) {
        renameFileWithWindowsRetry(asidePath, targetPath)
      }
      throw placeError
    }
  }
}

export async function renameOverLockedTargetAsync(
  tmpPath: string,
  targetPath: string,
  moveLockedTargetAside: boolean
): Promise<void> {
  try {
    await renameFileWithWindowsRetryAsync(tmpPath, targetPath)
  } catch (error) {
    if (!moveLockedTargetAside || !isPermissionError(error)) {
      throw error
    }
    const asidePath = getLockedExecutableAsidePath(targetPath)
    await removeFileWithWindowsRetryAsync(asidePath)
    await renameFileWithWindowsRetryAsync(targetPath, asidePath)
    try {
      await renameFileWithWindowsRetryAsync(tmpPath, targetPath)
    } catch (placeError) {
      // Restore the registered path if placement fails.
      const targetExists = await stat(targetPath).then(
        () => true,
        () => false
      )
      if (!targetExists) {
        await renameFileWithWindowsRetryAsync(asidePath, targetPath)
      }
      throw placeError
    }
  }
}
