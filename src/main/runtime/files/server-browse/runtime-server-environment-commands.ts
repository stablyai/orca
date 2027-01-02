import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { Dirent } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'
import { withoutStrayTrailingSpace } from '../../../filesystem/ensure-directory'

function resolveServerBrowsePath(pathValue: string): string {
  const requested = pathValue || '~'
  if (requested.includes('\0')) {
    throw new Error('Path cannot contain null bytes')
  }
  if (requested.trimEnd() === '~') {
    return homedir()
  }
  if (/^~[\\/]/.test(requested)) {
    return resolve(homedir(), requested.slice(2))
  }
  if (isAbsolute(requested)) {
    return resolve(requested)
  }
  return resolve(homedir(), requested)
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
    options: { markGitRepos?: boolean } = {}
  ): Promise<{
    resolvedPath: string
    entries: (DirEntry & { isGitRepo?: true })[]
    pathFlavor: FilesystemPathFlavor
    isGitRepo?: boolean
  }> {
    const { isServerDriveListRequest, listWindowsDrives } = await import('./windows-drive-listing')
    if (isServerDriveListRequest(pathValue)) {
      return listWindowsDrives()
    }
    const dirPath = resolve(
      await withoutStrayTrailingSpace(resolveServerBrowsePath(pathValue.trimStart()))
    )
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
    const { sortDirEntries } = await import('#shared/file-listing/file-name-sort')
    sortDirEntries(mapped)
    const pathFlavor = process.platform === 'win32' ? 'win32' : 'posix'
    if (!options.markGitRepos) {
      return { resolvedPath: dirPath, entries: mapped, pathFlavor }
    }
    // Opt-in: the phone's Add project browser badges repos; other browsers skip the extra stats.
    const { hasGitMarker, markGitRepoEntries } = await import('./browse-git-repo-marker')
    const [marked, isGitRepo] = await Promise.all([
      markGitRepoEntries(dirPath, mapped),
      hasGitMarker(dirPath, { followSymlink: true })
    ])
    return { resolvedPath: dirPath, entries: marked, pathFlavor, isGitRepo }
  }

  async isGitAvailable(): Promise<boolean> {
    const [{ probeGitAvailability }, { gitExecFileAsync }] = await Promise.all([
      import('../../../git/command-runner/host-routing/git-availability'),
      import('../../../git/command-runner/git-exec-file')
    ])
    return probeGitAvailability(gitExecFileAsync, { cwd: process.cwd(), timeout: 3000 })
  }
}
