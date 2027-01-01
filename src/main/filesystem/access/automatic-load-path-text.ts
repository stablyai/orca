import { isWindowsDeviceNamespacePath } from '#shared/file-access/unc-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { usesWindowsPaths } from '../windows-entry-name'

function toBackslashes(filePath: string): string {
  return filePath.replace(/\//g, '\\')
}

/** A Windows device-namespace path (`\\?\`, `\\.\`), which can name devices and shares alike. */
export function isDeviceNamespacePath(filePath: string): boolean {
  return usesWindowsPaths() && isWindowsDeviceNamespacePath(filePath)
}

/** WSL UNC paths stay on this machine and are excluded from network shares. */
export function isNetworkSharePath(filePath: string): boolean {
  if (!usesWindowsPaths() || isDeviceNamespacePath(filePath)) {
    return false
  }
  const normalized = toBackslashes(filePath)
  return normalized.startsWith('\\\\') && parseWslUncPath(normalized) === null
}
