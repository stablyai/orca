import { lstatSync, statSync } from 'node:fs'
import { join, parse, resolve, sep, win32 } from 'node:path'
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

// A deferred Windows cleanup checked the recorded path, not a guest behind a junction or link.
export function isDirectTrustPath(path: string): boolean {
  if (process.platform !== 'win32') {
    return true
  }
  const absolute = resolve(path)
  // Parse the full UNC share, keeping the original namespace for filesystem calls.
  const plain = stripWin32LongPathPrefix(absolute)
  const suffix = plain.slice(parse(plain).root.length)
  let current = absolute.slice(0, absolute.length - suffix.length)
  try {
    for (const part of suffix.split(sep)) {
      current = join(current, part)
      if (lstatSync(current).isSymbolicLink()) {
        return false
      }
    }
    return true
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return true
  }
}
