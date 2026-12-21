import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { normalizePathEntry } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  classifyDriveLetters,
  driveLetterClassifiedAt
} from '../../wsl/filesystem/drive-letter-kinds'
import { hasSameIdentity } from '../installation/cli-command-filesystem-transaction'
import { isMissingError } from '../installation/cli-install-errors'
import { splitPathEntries } from './cli-install-path-format'

function driveLetter(path: string): string {
  return /^([A-Za-z]):[\\/]/.exec(path)?.[1]?.toUpperCase() ?? ''
}

async function localDrives(paths: string[]): Promise<Set<string>> {
  const letters = paths.map(driveLetter).filter(Boolean)
  const since = Date.now()
  const kinds = await classifyDriveLetters(letters, undefined, Infinity, since).catch(() => [])
  const local = new Set<string>()
  if (process.env.SystemDrive?.toUpperCase() === 'C:') {
    local.add('C')
  }
  for (const { letter, share } of kinds) {
    if (share === null && (driveLetterClassifiedAt(letter) ?? -1) >= since) {
      local.add(letter)
    }
  }
  return local
}

export async function findShadowingWindowsCli(
  bundledPath: string,
  processPath: string | null
): Promise<string | undefined> {
  const directories = splitPathEntries('win32', processPath)
    .map((entry) => normalizePathEntry('win32', entry))
    .filter(Boolean)
  if (!directories.length || join(directories[0], 'orca.exe') === bundledPath) {
    return undefined
  }

  const drives =
    process.platform === 'win32' ? await localDrives([...directories, bundledPath]) : null
  const isLocal = (path: string): boolean =>
    drives ? drives.has(driveLetter(path)) : isAbsolute(path) && !/^[\\/]{2}/.test(path)
  if (!isLocal(bundledPath)) {
    return undefined
  }
  for (const directory of directories) {
    // An unresolved earlier entry makes the first match uncertain.
    if (!isLocal(directory)) {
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
      const bundled = await stat(bundledPath, { bigint: true }).catch(() => null)
      if (!bundled?.isFile() || !first.ino || !bundled.ino || hasSameIdentity(first, bundled)) {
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
