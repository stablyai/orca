import { stat } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'
import { isWindowsReservedDeviceName } from '../windows-entry-name'
import { isDescendantOrEqualExact } from './filesystem-path-containment'

export function nativeDiskPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    isAbsolute(path) &&
    !/^[\\/]{2}/.test(path) &&
    !/[\t\r\n\0]/.test(path) &&
    !path.split(/[\\/]/).includes('..') &&
    (process.platform !== 'win32' ||
      (/^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(':'))) &&
    !isWindowsReservedDeviceName(path)
  )
}

export async function worktreeRegularFileExists(
  root: string,
  file: string,
  authorize: (path: string) => Promise<string>,
  owns: (realRoot: string, realFile: string) => Promise<boolean>
): Promise<boolean> {
  if (!nativeDiskPath(root) || !nativeDiskPath(file)) {
    return false
  }
  const resolvedRoot = resolve(root)
  const resolvedFile = resolve(file)
  if (resolvedRoot === resolvedFile || !isDescendantOrEqualExact(resolvedFile, resolvedRoot)) {
    return false
  }
  const [realRoot, realFile] = await Promise.all([authorize(resolvedRoot), authorize(resolvedFile)])
  return (
    nativeDiskPath(realRoot) &&
    nativeDiskPath(realFile) &&
    realFile.startsWith(realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`) &&
    (await stat(realFile)).isFile() &&
    (await owns(realRoot, realFile))
  )
}
