import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizePathEntry } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { hasSameIdentity } from '../installation/cli-command-filesystem-transaction'
import { isMissingError } from '../installation/cli-install-errors'
import { isAbsoluteForPlatform, splitPathEntries } from './cli-install-path-format'

export async function findShadowingWindowsCli(
  bundledPath: string,
  processPath: string | null
): Promise<string | undefined> {
  for (const entry of splitPathEntries('win32', processPath)) {
    const directory = normalizePathEntry('win32', entry)
    if (!directory) {
      continue
    }
    // A shell may resolve relative paths elsewhere. Avoid probing UNC paths from Settings.
    if (!isAbsoluteForPlatform(process.platform, directory) || /^[\\/]{2}/.test(directory)) {
      return undefined
    }
    const candidate = join(directory, 'orca.exe')
    if (candidate === bundledPath) {
      return undefined
    }
    try {
      const first = await stat(candidate, { bigint: true })
      if (!first.isFile()) {
        continue
      }
      const bundled = await stat(bundledPath, { bigint: true })
      if (!bundled.isFile() || !first.ino || !bundled.ino || hasSameIdentity(first, bundled)) {
        return undefined
      }
      return candidate
    } catch (error) {
      if (!isMissingError(error)) {
        return undefined
      }
    }
  }
  return undefined
}
