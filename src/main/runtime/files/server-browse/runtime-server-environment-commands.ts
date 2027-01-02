// Electron's patched fs lists a *.asar as a folder and holds it open on Windows.
import { readdirWithFileTypes, stat } from '../../../filesystem/asar-transparent-fs'
import { homedir } from 'node:os'
import type { Dirent } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { HostDirectoryPageRequest } from '#shared/file-listing/host-directory-browse'
import type { RuntimeServerDirectoryListing } from '#shared/rpc-contract/filesystem/file-rpc-results'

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

export class RuntimeServerEnvironmentCommands {
  async browseDirectory(
    pathValue: string,
    options: { markGitRepos?: boolean } & Partial<HostDirectoryPageRequest> = {}
  ): Promise<RuntimeServerDirectoryListing> {
    const { isServerDriveListRequest, listWindowsDrives } = await import('./windows-drive-listing')
    if (isServerDriveListRequest(pathValue)) {
      return listWindowsDrives()
    }
    const dirPath = resolveServerBrowsePath(pathValue)
    const dirStat = await stat(dirPath)
    if (!dirStat.isDirectory()) {
      throw new Error(`${dirPath} is not a directory`)
    }
    const { filterHostBrowseEntries } = await import('#shared/file-listing/host-directory-browse')
    const read = await readdirWithFileTypes(dirPath)
    // Before the links are followed: one that cannot match needs no stat.
    const entries =
      options.limit === undefined
        ? read
        : filterHostBrowseEntries(read, options.query ?? '', options.hideDotfiles)
    const mapped = await Promise.all(
      entries
        .filter((entry) => entry.name !== '.' && entry.name !== '..')
        .map(async (entry) => ({
          name: entry.name,
          isDirectory: await isBrowseEntryDirectory(dirPath, entry),
          isSymlink: entry.isSymbolicLink()
        }))
    )
    const { sortDirEntries } = await import('#shared/file-listing/file-name-sort')
    sortDirEntries(mapped)
    const pathFlavor = process.platform === 'win32' ? 'win32' : 'posix'
    let listing: RuntimeServerDirectoryListing = {
      resolvedPath: dirPath,
      entries: mapped,
      pathFlavor
    }
    if (options.limit !== undefined) {
      const { dirEntryPageAfter } = await import('#shared/file-listing/file-dir-page')
      listing = { ...listing, ...dirEntryPageAfter(mapped, options.after, options.limit) }
    }
    if (!options.markGitRepos) {
      return listing
    }
    // Opt-in: the phone's Add project browser badges repos; other browsers skip the extra stats.
    const { hasGitMarker, markGitRepoEntries } = await import('./browse-git-repo-marker')
    const [marked, isGitRepo] = await Promise.all([
      markGitRepoEntries(dirPath, listing.entries),
      hasGitMarker(dirPath, { followSymlink: true })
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
