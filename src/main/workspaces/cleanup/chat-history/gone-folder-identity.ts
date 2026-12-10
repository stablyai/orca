import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import type { WslMappedDriveAnswer } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath, presence } from './folder-presence'

export type FolderIdentity = string

export async function identityOf(path: string): Promise<FolderIdentity | null> {
  // Bigint: NTFS file ids exceed 2^53 and would round together; inode 0 means no identity.
  return stat(path, { bigint: true }).then(
    (stats) => (stats.isDirectory() && stats.ino !== 0n ? `${stats.dev}:${stats.ino}` : null),
    () => null
  )
}

/** A gone folder: the deepest existing ancestor of a path and the first missing name below it. */
export type GoneFolder = { ancestor: string; ancestorId: FolderIdentity; name: string }

/** Null when the path exists or its state can't be proven; byte-exact, never re-spelled. */
export async function goneFolderOf(path: string): Promise<GoneFolder | null> {
  let current = path
  let name: string | null = null
  for (;;) {
    const state = await presence(current)
    if (state === 'unknown') {
      return null
    }
    if (state === 'present') {
      const ancestorId = name === null ? null : await identityOf(current)
      return name !== null && ancestorId ? { ancestor: current, ancestorId, name } : null
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    name = basename(current)
    current = parent
  }
}

// macOS and Windows names usually ignore case and Unicode form, so protection compares them folded.
export const foldName = (name: string): string =>
  // Upper then lower folds case pairs one lowercasing misses (final sigma ς and σ are both Σ).
  process.platform === 'linux' ? name : name.normalize('NFC').toUpperCase().toLowerCase()

export function goneFolderKey(folder: GoneFolder): string {
  return `${folder.ancestorId}/${foldName(folder.name)}`
}

export async function isInGoneFolder(
  cwd: string | null | undefined,
  folderKey: string,
  answers: WslMappedDriveAnswer[] | undefined
): Promise<boolean> {
  const folder = cwd && isSafeCleanupPath(cwd, answers) ? await goneFolderOf(cwd) : null
  return folder !== null && goneFolderKey(folder) === folderKey
}
