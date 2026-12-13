import { link } from 'node:fs/promises'
import { dirname } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { grantDirAclAsync } from '../windows/windows-directory-acl'
import { isPermissionError } from './permission-errors'

export async function publishFileWithoutOverwriteAsync(
  sourcePath: string,
  targetPath: string
): Promise<boolean> {
  let repairWindowsAcl = process.platform === 'win32'
  for (;;) {
    try {
      await link(sourcePath, targetPath)
      return true
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EEXIST') {
        return false
      }
      if (!repairWindowsAcl || !isPermissionError(error)) {
        throw error
      }
      await grantDirAclAsync(dirname(targetPath))
      repairWindowsAcl = false
    }
  }
}
