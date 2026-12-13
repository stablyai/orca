import type { Dirent } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DirEntry } from '../../../shared/file-listing/directory-entry'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'

// Cap per-entry stat calls so giant flat directories stay responsive.
const MAX_STAT_ENTRIES = 5_000

function timestampsFromStat(entryStat: { mtimeMs: number; birthtimeMs: number }): {
  mtimeMs?: number
  birthtimeMs?: number
} {
  return {
    ...(Number.isFinite(entryStat.mtimeMs) ? { mtimeMs: entryStat.mtimeMs } : {}),
    ...(Number.isFinite(entryStat.birthtimeMs) && entryStat.birthtimeMs > 0
      ? { birthtimeMs: entryStat.birthtimeMs }
      : {})
  }
}

export function classifyFilesystemDirectoryEntries(
  dirPath: string,
  entries: readonly Dirent[],
  followSymlinks: boolean,
  authorize: (path: string) => Promise<string>,
  resolvedDirPath: string = dirPath,
  includeMetadata = false
): Promise<DirEntry[]> {
  const collectTimestamps = includeMetadata && entries.length <= MAX_STAT_ENTRIES
  return mapWithConcurrency(entries, includeMetadata ? 16 : 8, async (entry) => {
    const isSymlink = entry.isSymbolicLink()
    let isDirectory = !isSymlink && entry.isDirectory()
    let timestamps: { mtimeMs?: number; birthtimeMs?: number } = {}
    if (isSymlink && followSymlinks) {
      try {
        const targetStat = await stat(windowsFsPath(await authorize(join(dirPath, entry.name))))
        isDirectory = targetStat.isDirectory()
        if (collectTimestamps) {
          timestamps = timestampsFromStat(targetStat)
        }
      } catch {
        // Broken or unauthorized targets remain file-like.
      }
    } else if (collectTimestamps) {
      try {
        timestamps = timestampsFromStat(
          await lstat(windowsFsPath(join(resolvedDirPath, entry.name)))
        )
      } catch {
        // Entries removed or unreadable mid-scan still list without timestamps.
      }
    }
    return { name: entry.name, isDirectory, isSymlink, ...timestamps }
  })
}
