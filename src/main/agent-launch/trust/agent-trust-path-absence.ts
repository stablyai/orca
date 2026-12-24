import { lstatSync, statSync } from 'node:fs'
import { win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'

/** Worker only. An unavailable share or mapped drive can also report ENOENT. */
export function isAbsentTrustPath(path: string): boolean {
  if (process.platform === 'win32') {
    statSync(win32.parse(stripWin32LongPathPrefix(win32.normalize(path))).root)
  }
  try {
    lstatSync(path)
    return false
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return true
  }
}
