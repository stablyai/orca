import { isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import type { Stats } from 'node:fs'
import { lstat, mkdir, rm } from 'node:fs/promises'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  normalizeRuntimePathSeparators
} from '../../../../shared/file-access/cross-platform-path'
import { resolveCreatePathAlias } from '../../../workspaces/creation/worktree-create-in-flight'
import { withoutWin32Namespace } from '../../../filesystem/win32-namespaced-project-path'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { hasErrorCode, isFileMissing } from '../../../../shared/errors/errno-code'

export type ClaimedCloneTarget = {
  canCleanup: boolean
  ownedDirectoryIdentity: CloneDirectoryIdentity | null
}

type CloneDirectoryIdentity = Pick<Stats, 'dev' | 'ino'>

// A github.com repository is exactly owner/name, so anything after that belongs to a web page.
// Git resolves dot segments itself, so an address holding one is left alone.
const GITHUB_PAGE_URL =
  /^(?!\S*\/\.\.?(?:[/?#]|$))(https?:\/\/(?:www\.)?github\.com\/[^/?#\s]+\/[^/?#\s]+)(?:\/+[^/?#]|\/*[?#])/i

// GitLab ends a project's path before `/-/` on every host. An address ending in .git may be a real repository there.
const GITLAB_PAGE_URL =
  /^(?!\S*(?:\/\.\.?(?:[/?#]|$)|\.git\/*$))(https?:\/\/[^/?#\s@]+(?:\/(?!-\/)[^/?#\s]+){2,})\/-\/[^/?#\s]/i

const GITLAB_PROJECT_ROOT_URL =
  /^(https?:\/\/gitlab\.com(?:\/(?!(?:\.{1,2}|-)[/?#])[^\\/?#\s]+){2,})\/*[?#]/i

// An Azure DevOps repository is the one name after `/_git/`, except in its `_git/_full/<name>` clone addresses.
const AZURE_DEVOPS_PAGE_URL =
  /^(?!\S*(?:\/\.\.?(?:[/?#]|$)|\.git\/*$))(https?:\/\/[^/?#\s@]+\/(?:[^/?#\s]+\/)*?_git\/(?!_(?:full|optimized)\/)[^/?#\s]+)(?:\/+[^/?#\s]|\/*[?#])/i

// Bitbucket Cloud and Codeberg repositories are exactly owner/name, except Bitbucket snippets, which nest deeper.
const BITBUCKET_OR_CODEBERG_PAGE_URL =
  /^(?!\S*\/\.\.?(?:[/?#]|$))((?:https?:\/\/(?:www\.)?bitbucket\.org(?!\/snippets\/)|https?:\/\/codeberg\.org)\/[^/?#\s]+\/[^/?#\s]+)(?:\/+[^/?#]|\/*[?#])/i

const CLONE_COMMAND = /^git\s+clone\s+([^\s"'-]\S*)$/

const FORGE_REPOSITORY_WITHOUT_SCHEME =
  /^(?:(?:www\.)?(?:github\.com|bitbucket\.org)|gitlab\.com|codeberg\.org)\/[^/?#\s]+\/[^/?#\s]/i

/** The repository address behind a pasted clone command, forge name or forge page. */
export async function cloneUrlFromPaste(pasted: string, destination: string): Promise<string> {
  const source = CLONE_COMMAND.exec(pasted)?.[1] ?? pasted
  const isWebAddress =
    FORGE_REPOSITORY_WITHOUT_SCHEME.test(source) &&
    !(await isLocalCloneSource(resolve(destination, source)))
  return cloneUrlFromForgePage(isWebAddress ? `https://${source}` : source)
}

async function isLocalCloneSource(path: string): Promise<boolean> {
  // Looking inside a stopped WSL distro would start it.
  if (await blockedWslDistroForPath(path)) {
    return false
  }
  // Git also finds a bare repository at `<path>.git`.
  return lstat(path)
    .catch(() => lstat(`${path}.git`))
    .then(
      () => true,
      () => false
    )
}

function cloneUrlFromForgePage(url: string): string {
  const page =
    GITHUB_PAGE_URL.exec(url) ??
    GITLAB_PAGE_URL.exec(url) ??
    GITLAB_PROJECT_ROOT_URL.exec(url) ??
    AZURE_DEVOPS_PAGE_URL.exec(url) ??
    BITBUCKET_OR_CODEBERG_PAGE_URL.exec(url)
  return page?.[1] ?? url
}

/** Path part of a clone source: scp-style host prefixes removed, URL schemes kept. */
function cloneSourcePath(url: string): { path: string; windows: boolean } {
  if (/^[A-Za-z]:[\\/]/.test(url) || url.startsWith('\\\\')) {
    return { path: url.replace(/\.git[\\/]*$/, ''), windows: true }
  }
  const source = url.replace(/\.git\/*$/, '')
  const scpPath = !source.includes('://')
    ? source.match(/^(?:[^@/:]+@)?(?:\[[^\]]+\]|[^:/\s]+):(.+)$/)?.[1]
    : undefined
  return { path: scpPath ?? source, windows: false }
}

function assertCloneFolderName(name: string, message: string): string {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error(message)
  }
  return name
}

export function deriveCloneRepoNameFromUrl(url: string): string {
  // Reject dot destinations before cleanup could remove a parent or unrelated folder.
  const { path, windows } = cloneSourcePath(url)
  const repoName = windows ? win32.basename(path) : posix.basename(path)
  return assertCloneFolderName(repoName, 'Invalid repository name derived from URL')
}

/** The segment above the repository (GitHub owner, GitLab group), or null when there is none. */
export function deriveCloneOwnerFromUrl(url: string): string | null {
  const { path, windows } = cloneSourcePath(url)
  const pathOps = windows ? win32 : posix
  const repoPath = windows ? path : path.replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, '')
  const parentPath = pathOps.dirname(repoPath)
  // Azure DevOps URL remotes (https or on-prem ssh://) put a `_git` route marker between the project
  // and the repository; a local or scp path's real `_git` folder stays the owner.
  const underGitMarker = repoPath !== path && posix.basename(parentPath).toLowerCase() === '_git'
  const owner = pathOps.basename(underGitMarker ? posix.dirname(parentPath) : parentPath)
  return owner && owner !== '.' && owner !== '..' && !owner.includes(':') ? owner : null
}

export function deriveValidatedClonePath(args: {
  url: string
  destination: string
  folderName?: string
}): string {
  const destination = withoutWin32Namespace(args.destination)
  if (
    !destination ||
    !isAbsolute(destination) ||
    (process.platform !== 'win32' && isWindowsAbsolutePathLike(destination))
  ) {
    throw new Error('Clone destination must be an absolute path')
  }

  const requestedFolderName = args.folderName?.trim()
  const repoName = requestedFolderName
    ? assertCloneFolderName(requestedFolderName, 'Invalid clone folder name')
    : deriveCloneRepoNameFromUrl(args.url)

  const clonePath = join(destination, repoName)
  const resolvedDestination = resolve(destination)
  const resolvedClonePath = resolve(clonePath)
  const pathFromDestination = relative(resolvedDestination, resolvedClonePath)
  if (
    pathFromDestination === '' ||
    pathFromDestination === '..' ||
    pathFromDestination.startsWith(`..${sep}`) ||
    isAbsolute(pathFromDestination)
  ) {
    throw new Error('Clone path must be inside the destination directory')
  }

  return clonePath
}

/** Git-registered projects save Git's resolved checkout path, so a folder reached through a
 *  symlink matches by its resolved spelling as well as the typed one. */
export async function getSavedProjectPathKeys(path: string): Promise<string[]> {
  // A clone target may not exist yet (or was deleted); its existing ancestors still resolve.
  const resolved = await resolveCreatePathAlias(path)
  return [...new Set([getClonePathComparisonKey(path), getClonePathComparisonKey(resolved)])]
}

export function getClonePathComparisonKey(rawClonePath: string): string {
  // A project saved namespaced before create/clone canonicalisation still matches its plain spelling.
  const clonePath = withoutWin32Namespace(rawClonePath)
  const resolvedClonePath = isWindowsAbsolutePathLike(clonePath) ? clonePath : resolve(clonePath)
  const normalized = normalizeRuntimePathSeparators(resolvedClonePath)
  const wslUncMatch = normalized.match(/^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i)
  if (wslUncMatch) {
    // WSL paths stay case-sensitive after the UNC server/distro prefix.
    const linuxPath = (wslUncMatch[2] ?? '').replace(/\/+$/, '')
    return `//wsl/${wslUncMatch[1].toLowerCase()}${linuxPath}`
  }
  return normalizeRuntimePathForComparison(resolvedClonePath)
}

export async function claimCloneTarget(clonePath: string): Promise<ClaimedCloneTarget> {
  try {
    await mkdir(clonePath, { recursive: false })
    return {
      canCleanup: true,
      ownedDirectoryIdentity: cloneDirectoryIdentity(await lstat(clonePath))
    }
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return { canCleanup: false, ownedDirectoryIdentity: null }
    }
    throw error
  }
}

export async function cleanupClaimedCloneTarget(
  clonePath: string,
  claimedTarget: ClaimedCloneTarget,
  strict = false
): Promise<void> {
  if (!claimedTarget.canCleanup || !claimedTarget.ownedDirectoryIdentity) {
    return
  }

  try {
    const currentStats = await lstat(clonePath)
    if (!currentStats.isDirectory()) {
      return
    }
    if (
      !isSameCloneDirectoryIdentity(
        claimedTarget.ownedDirectoryIdentity,
        cloneDirectoryIdentity(currentStats)
      )
    ) {
      return
    }
  } catch (error) {
    if (strict && !isFileMissing(error)) {
      throw error
    }
    return
  }

  const cleanup = rm(clonePath, {
    recursive: true,
    force: true,
    ...(strict ? { maxRetries: 8, retryDelay: 150 } : { maxRetries: 0 })
  })
  await (strict ? cleanup : cleanup.catch(() => {}))
}

function cloneDirectoryIdentity(stats: Stats): CloneDirectoryIdentity {
  // No birthtime: over \\wsl.localhost it changes when Git writes into the folder.
  return { dev: stats.dev, ino: stats.ino }
}

function isSameCloneDirectoryIdentity(
  a: CloneDirectoryIdentity,
  b: CloneDirectoryIdentity
): boolean {
  return a.dev === b.dev && a.ino === b.ino
}
