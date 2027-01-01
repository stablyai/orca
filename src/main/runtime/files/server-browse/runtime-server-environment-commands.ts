import { mkdir, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { Dirent } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'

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

  /** Makes one new folder directly inside an existing one; never a missing parent, never over an entry. */
  async createDirectory(parentPath: string, name: string): Promise<{ createdPath: string }> {
    const [
      { isServerDriveListRequest },
      { assertWindowsUsableEntryName },
      { createPathError },
      { isENOENT }
    ] = await Promise.all([
      import('./windows-drive-listing'),
      import('../../../filesystem/windows-entry-name'),
      import('../../../filesystem/local-file-io/filesystem-create-path'),
      import('../../../filesystem/local-file-io/filesystem-path-containment')
    ])
    // oxlint-disable-next-line no-control-regex -- control characters are what this refuses.
    if (name.trim() === '' || name === '.' || name === '..' || /[\\/\x00-\x1F]/.test(name)) {
      throw new Error("Enter a folder name that isn't . or .. and has no / or \\")
    }
    if (isServerDriveListRequest(parentPath)) {
      throw new Error('Open a drive before creating a folder')
    }
    // The browser sends back a resolved path, where a trailing space is part of the folder's name.
    const resolvedParentPath = isAbsolute(parentPath)
      ? resolve(parentPath)
      : resolveServerBrowsePath(parentPath)
    const createdPath = join(resolvedParentPath, name)
    assertWindowsUsableEntryName(createdPath)
    try {
      if (!(await stat(resolvedParentPath)).isDirectory()) {
        throw new Error(`Path is not a folder: ${resolvedParentPath}. Choose a folder instead.`)
      }
      await mkdir(createdPath)
    } catch (error) {
      throw isENOENT(error)
        ? new Error(`Folder does not exist: ${resolvedParentPath}. Choose an existing folder.`)
        : createPathError(error, name)
    }
    return { createdPath }
  }

  async isGitAvailable(): Promise<boolean> {
    const [{ probeGitAvailability }, { gitExecFileAsync }] = await Promise.all([
      import('../../../git/command-runner/host-routing/git-availability'),
      import('../../../git/command-runner/git-exec-file')
    ])
    return probeGitAvailability(gitExecFileAsync, { cwd: process.cwd(), timeout: 3000 })
  }
}
