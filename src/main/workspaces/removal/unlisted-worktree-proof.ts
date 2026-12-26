import { stat } from 'node:fs/promises'
import { dirname, join, win32 } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { parseWslUncPath, toWindowsWslDrivePath } from '#shared/file-access/wsl-paths'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  readGitAdminFile,
  resolveGitCommonDirectory
} from '#shared/git/metadata/git-common-directory'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { splitWorktreeId } from '#shared/worktree/id'
import { readWorktreeLinks } from '../../git/worktrees/removal/worktree-prune-guard'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { localWorktreePathPresence } from '../catalog/local-worktree-path-presence'
import { wasWorkspaceRemovedInOrca } from './workspaces-removed-in-orca'

type Presence = typeof localWorktreePathPresence

/** Git for Windows and WSL Git can't read each other's records there, so an absent row proves nothing. */
export function unlistedWorktreesNeedProof(repo: Repo): boolean {
  return (
    process.platform === 'win32' &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !isFolderRepo(repo) &&
    // A repo inside a distro is always read by that distro's Git.
    !isWslBackedPath(repo.path)
  )
}

/** Which of these unlisted worktrees are not proven removed, so nothing saved for them may go. */
export async function worktreesNotProvenRemoved(
  repo: Repo,
  unlistedIds: readonly string[],
  presenceOf: Presence = localWorktreePathPresence
): Promise<string[]> {
  if (unlistedIds.length === 0 || !unlistedWorktreesNeedProof(repo)) {
    return []
  }
  let records: Promise<ReadonlySet<string> | null> | undefined
  const recorded = async (path: string): Promise<boolean> => {
    records ??= readRecordedPlaces(repo.folderUpgradeGitRootPath ?? repo.path)
    const places = await records
    return places === null || places.has(placeOf(path))
  }
  const kept = await Promise.all(
    unlistedIds.map(async (id) => {
      const parsed = splitWorktreeId(id)
      if (parsed?.repoId !== repo.id || wasWorkspaceRemovedInOrca(LOCAL_EXECUTION_HOST_ID, id)) {
        return false
      }
      const path = parsed.worktreePath
      if (isWslBackedPath(path)) {
        // Looking at a distro folder could start the distro; a mapped drive's record names another path.
        return parseWslUncPath(path) === null || recorded(path)
      }
      return (await folderProof(path, presenceOf)) ?? recorded(path)
    })
  )
  return unlistedIds.filter((_, index) => kept[index])
}

/** True: still a checkout, or can't tell. False: deleted. Null: the folder alone doesn't say. */
async function folderProof(path: string, presenceOf: Presence): Promise<boolean | null> {
  if ((await presenceOf(join(path, '.git'))) !== 'missing') {
    return true
  }
  const folder = await presenceOf(path)
  if (folder === 'unknown') {
    return true
  }
  // Without its parent folder the whole drive may be away.
  return folder === 'missing' && (await presenceOf(dirname(path))) === 'directory' ? false : null
}

/** Null when the records can't be read. */
async function readRecordedPlaces(repoPath: string): Promise<ReadonlySet<string> | null> {
  try {
    const commonDir = await resolveGitCommonDirectory(
      repoPath,
      {},
      {
        statPath: (file) => stat(file),
        readPath: (file) => readGitAdminFile(file),
        join,
        resolvePath: (base, pointer) => {
          const path = resolveGitMetadataPath(base, pointer)
          if (path && isWslBackedPath(path)) {
            throw new Error('The Git folder is inside a WSL distro.')
          }
          return path
        },
        parseMarker: parseGitdirMarkerPayload,
        isMissing: isDefinitiveAbsence
      }
    )
    if (!commonDir) {
      return null
    }
    const links = await readWorktreeLinks(join(commonDir, 'worktrees'))
    return new Set(
      links.map(({ entry, link }) => {
        const path = link.replace(/[\\/]\.git$/, '')
        return placeOf(/^(?:[\\/]|[A-Za-z]:)/.test(path) ? path : win32.resolve(entry, path))
      })
    )
  } catch (error) {
    console.warn('[worktrees] Could not read worktree records; keeping unlisted ones:', error)
    return null
  }
}

/** One key for each spelling of a place: `/mnt/c/x`, `C:\x`; `/home/x`, `\\wsl.localhost\D\home\x`. */
function placeOf(path: string): string {
  const linux = parseWslUncPath(path)?.linuxPath ?? (/^\/(?!\/)/.test(path) ? path : null)
  const windows = linux ? toWindowsWslDrivePath(linux) : path
  // A record names no distro, so the same path in two distros counts as one.
  const place = windows ? win32.normalize(windows).toLowerCase() : (linux ?? path)
  return place.replace(/(?<=[^:\\/])[\\/]+$/, '').normalize('NFC')
}
