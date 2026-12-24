import { posix, win32 } from 'node:path'

export function stripWindowsDevicePrefix(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
}

/** One form per folder: Windows paths lose case and the `\\?\` prefix junctions can report. */
export function canonicalClaudeProfilePath(
  path: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== 'win32') {
    return posix.resolve(path)
  }
  return win32.resolve(stripWindowsDevicePrefix(path)).toLowerCase()
}

/** Whether two paths name the same folder, in the canonical form above. */
export function sameClaudeProfilePath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return canonicalClaudeProfilePath(left, platform) === canonicalClaudeProfilePath(right, platform)
}
