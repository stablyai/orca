import { readFile, realpath, stat } from 'node:fs/promises'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isUnavailablePathError } from '../../../filesystem/path-availability-watch'
import { resolveRuntimePath } from '../../../../shared/file-access/cross-platform-path'
import { isMissingGitAdminEntry } from '../../../../shared/git/metadata/git-common-directory'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'

type WorktreeCommonGitDirectory =
  | { kind: 'resolved'; path: string; isPrimaryCheckout: boolean }
  | { kind: 'unavailable' }

async function readCommonDirPointer(gitDirPath: string): Promise<string | null> {
  try {
    return (await readFile(resolveRuntimePath(gitDirPath, 'commondir'), 'utf8')).trim() || null
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return null
    }
    throw error
  }
}

export async function resolveWorktreeCommonGitDirectory(
  repo: Repo
): Promise<WorktreeCommonGitDirectory | null> {
  const dotGitPath = resolveRuntimePath(repo.path, '.git')
  const dotGitStat = await stat(dotGitPath).catch((error: unknown) => {
    if (!isUnavailablePathError(error)) {
      console.warn(`[worktree-base-watcher] cannot stat git marker for ${repo.id}:`, error)
      return undefined
    }
    return null
  })
  if (dotGitStat === null) {
    // A bare repository has HEAD at its root, with no .git marker to wait for.
    try {
      return (await stat(resolveRuntimePath(repo.path, 'HEAD'))).isFile()
        ? null
        : { kind: 'unavailable' }
    } catch (error) {
      return isUnavailablePathError(error) ? { kind: 'unavailable' } : null
    }
  }
  if (!dotGitStat) {
    return null
  }
  if (dotGitStat.isDirectory()) {
    return { kind: 'resolved', path: dotGitPath, isPrimaryCheckout: true }
  }
  if (!dotGitStat.isFile()) {
    return null
  }
  try {
    const content = await readFile(dotGitPath, 'utf8')
    const gitDir = parseGitdirMarkerPayload(content)
    if (!gitDir) {
      return null
    }
    // Git resolves relative `gitdir:` pointers from the physical checkout, leaving symlinked aliases.
    const physicalRepoPath = await realpath(repo.path).catch(() => repo.path)
    const resolvedGitDir = resolveGitMetadataPath(physicalRepoPath, gitDir)
    if (!resolvedGitDir) {
      return null
    }
    const commonDirPointer = await readCommonDirPointer(resolvedGitDir)
    if (commonDirPointer) {
      const commonDirPath = resolveGitMetadataPath(resolvedGitDir, commonDirPointer)
      return commonDirPath
        ? { kind: 'resolved', path: commonDirPath, isPrimaryCheckout: false }
        : null
    }
    return { kind: 'resolved', path: resolvedGitDir, isPrimaryCheckout: true }
  } catch (error) {
    if (isUnavailablePathError(error)) {
      return { kind: 'unavailable' }
    }
    console.warn(`[worktree-base-watcher] cannot resolve git common dir for ${repo.id}:`, error)
    return null
  }
}
