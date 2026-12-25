import type { BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join, parse, sep } from 'node:path'
import { normalizePathEntry } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { queryDriveKindsOnce } from '../../wsl/filesystem/drive-letter-kinds'
import { hasSameIdentity } from '../installation/cli-command-filesystem-transaction'
import { isMissingError } from '../installation/cli-install-errors'
import { splitPathEntries } from './cli-install-path-format'

function driveLetter(path: string): string {
  return /^([A-Za-z]):[\\/]/.exec(path)?.[1]?.toUpperCase() ?? ''
}

async function localDrives(paths: string[]): Promise<Set<string>> {
  const system = process.env.SystemDrive?.toUpperCase()
  const letters = paths.map(driveLetter).filter((letter) => letter && `${letter}:` !== system)
  const kinds = await queryDriveKindsOnce(letters)
  const local = new Set(kinds.filter((kind) => kind.share === null).map((kind) => kind.letter))
  if (system && /^[A-Z]:$/.test(system)) {
    local.add(system[0])
  }
  return local
}

// A local drive can still lead to a remote share through a junction or symlink.
// Inspect parents in order before looking at the file itself.
async function inspectFile(path: string, checked: Set<string>): Promise<BigIntStats | null> {
  if (process.platform === 'win32') {
    const { root, dir } = parse(path)
    let parent = root
    for (const part of dir.slice(root.length).split(sep)) {
      parent = join(parent, part)
      if (!checked.has(parent)) {
        if ((await lstat(parent)).isSymbolicLink()) {
          return null
        }
        checked.add(parent)
      }
    }
  }
  const file = await lstat(path, { bigint: true })
  return file.isSymbolicLink() ? null : file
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
  const checked = new Set<string>()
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
      const first = await inspectFile(candidate, checked)
      if (!first) {
        return undefined
      }
      if (!first.isFile()) {
        continue
      }
      const bundled = await inspectFile(bundledPath, checked).catch(() => null)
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
