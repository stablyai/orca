import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  renameFileWithWindowsRetryAsync,
  renameFileWithWindowsRetry,
  retryWindowsRenameWithBackoff
} from '../../../shared/file-write/windows-retry-file-operations'
import { isPermissionError } from '../../filesystem/permission-errors'
import { grantDirAclAsync } from '../../windows/windows-directory-acl'

export async function publishSessionMarker(
  path: string,
  contents: string,
  canCommit?: () => boolean
): Promise<boolean> {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true })
  for (let attempt = 0; ; attempt++) {
    const temp = `${path}.${randomUUID()}.tmp`
    let committed = false
    try {
      await writeFile(temp, contents)
      committed = canCommit
        ? await retryWindowsRenameWithBackoff(() =>
            renameFileWithWindowsRetry(temp, path, canCommit, 1)
          )
        : await renameFileWithWindowsRetryAsync(temp, path)
      return committed
    } catch (error) {
      if (attempt || process.platform !== 'win32' || !isPermissionError(error)) {
        throw error
      }
      await grantDirAclAsync(dir)
    } finally {
      if (!committed) {
        await rm(temp, { force: true })
      }
    }
  }
}
