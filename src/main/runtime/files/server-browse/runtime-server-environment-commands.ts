import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { Dirent } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DirEntry } from '../../../../shared/file-listing/directory-entry'
import type { FilesystemPathFlavor } from '../../../../shared/file-access/filesystem-path-flavor'
import {
  filterHostBrowseEntries,
  type HostDirectoryListing,
  type HostDirectoryPageRequest
} from '../../../../shared/file-listing/host-directory-browse'

function resolveServerBrowsePath(pathValue: string): string {
  const trimmed = pathValue.trim() || '~'
  if (trimmed.includes('\0')) {
    throw new Error('Path cannot contain null bytes')
  }
  if (trimmed === '~') {
    return homedir()
  }
  if (/^~[\\/]/.test(trimmed)) {
    return resolve(homedir(), trimmed.slice(2))
  }
  if (isAbsolute(trimmed)) {
    return resolve(trimmed)
  }
  return resolve(homedir(), trimmed)
}

// Follow symlinked directories; Dirent alone reports false. Broken/looped links remain files (ENOENT/ELOOP).
async function isBrowseEntryDirectory(dirPath: string, entry: Dirent): Promise<boolean> {
  if (entry.isDirectory()) {
    return true
  }
  if (!entry.isSymbolicLink()) {
    return false
  }
  try {
    return (await stat(join(dirPath, entry.name))).isDirectory()
  } catch {
    return false
  }
}

/** Without `page` it lists every entry, as hosts did before paging. */
export async function browseServerDirectory(
  pathValue: string,
  page?: HostDirectoryPageRequest
): Promise<HostDirectoryListing> {
  const { isServerDriveListRequest, listWindowsDrives } = await import('./windows-drive-listing')
  if (isServerDriveListRequest(pathValue)) {
    return listWindowsDrives()
  }
  const dirPath = resolveServerBrowsePath(pathValue)
  const dirStat = await stat(dirPath)
  if (!dirStat.isDirectory()) {
    throw new Error(`${dirPath} is not a directory`)
  }
  const entries = await readdir(dirPath, { withFileTypes: true })
  const mapped = await Promise.all(
    entries
      .filter((entry) => entry.name !== '.' && entry.name !== '..')
      .map(async (entry) => ({
        name: entry.name,
        isDirectory: await isBrowseEntryDirectory(dirPath, entry),
        isSymlink: entry.isSymbolicLink()
      }))
  )
  const { sortDirEntries } = await import('../../../../shared/file-listing/file-name-sort')
  sortDirEntries(mapped)
  const listing: HostDirectoryListing = {
    resolvedPath: dirPath,
    entries: mapped,
    pathFlavor: process.platform === 'win32' ? 'win32' : 'posix'
  }
  if (!page) {
    return listing
  }
  const { dirEntryPageAfter } = await import('../../../../shared/file-listing/file-dir-page')
  const matching = filterHostBrowseEntries(mapped, page.query ?? '', page.hideDotfiles === true)
  return { ...listing, ...dirEntryPageAfter(matching, page.after, page.limit) }
}

export class RuntimeServerEnvironmentCommands {
  async browseDirectory(
    pathValue: string,
    options: { markGitRepos?: boolean; page?: HostDirectoryPageRequest } = {}
  ): Promise<{
    resolvedPath: string
    entries: (DirEntry & { isGitRepo?: true })[]
    pathFlavor: FilesystemPathFlavor
    total?: number
    hasMore?: boolean
    isGitRepo?: boolean
  }> {
    const listing = await browseServerDirectory(pathValue, options.page)
    const { isServerDriveListRequest } = await import('./windows-drive-listing')
    if (!options.markGitRepos || isServerDriveListRequest(pathValue)) {
      return listing
    }
    // Opt-in: the phone's Add project browser badges repos; other browsers skip the extra stats.
    const { hasGitMarker, markGitRepoEntries } = await import('./browse-git-repo-marker')
    const [marked, isGitRepo] = await Promise.all([
      markGitRepoEntries(listing.resolvedPath, listing.entries),
      hasGitMarker(listing.resolvedPath)
    ])
    return { ...listing, entries: marked, isGitRepo }
  }

  async isGitAvailable(): Promise<boolean> {
    const [{ probeGitAvailability }, { gitExecFileAsync }] = await Promise.all([
      import('../../../git/command-runner/host-routing/git-availability'),
      import('../../../git/command-runner/git-exec-file')
    ])
    return probeGitAvailability(gitExecFileAsync, { cwd: process.cwd(), timeout: 3000 })
  }
}
