import type { Dirent } from 'node:fs'
import { readlink, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { DirEntry } from '../../../shared/file-listing/directory-entry'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'

const LISTING_CONCURRENCY = 8

export function classifyFilesystemDirectoryEntries(
  dirPath: string,
  entries: readonly Dirent[],
  followSymlinks: boolean,
  authorize: (path: string) => Promise<string>
): Promise<DirEntry[]> {
  let folders: Set<string> | undefined
  // Bound extra reads even for a directory full of package links.
  let probesLeft = LISTING_CONCURRENCY
  return mapWithConcurrency(entries, LISTING_CONCURRENCY, async (entry) => {
    const isSymlink = entry.isSymbolicLink()
    let isDirectory = !isSymlink && entry.isDirectory()
    if (isSymlink && followSymlinks) {
      try {
        isDirectory = (
          await stat(windowsFsPath(await authorize(join(dirPath, entry.name))))
        ).isDirectory()
      } catch {
        // Broken or unauthorized targets remain file-like.
      }
    }
    const result: DirEntry = { name: entry.name, isDirectory, isSymlink }
    if (!isSymlink || (followSymlinks && !isDirectory) || probesLeft <= 0 || !entry.parentPath) {
      return result
    }
    probesLeft--
    // A resolved path can hide an intermediate link that is later repointed.
    const target = await readlink(join(entry.parentPath, entry.name)).catch(() => null)
    if (target && (dirname(target) === '.' || dirname(target) === entry.parentPath)) {
      folders ??= new Set(
        entries
          .filter((item) => item.isDirectory() && !item.isSymbolicLink())
          .map((item) => item.name)
      )
      const name = basename(target)
      if (folders.has(name)) {
        result.symlinkTargetName = name
      }
    }
    return result
  })
}
