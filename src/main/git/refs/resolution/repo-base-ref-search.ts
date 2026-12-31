import type { BaseRefSearchResult } from '../../../../shared/repository/repo-types'
import {
  clampRepoSearchRefsLimit,
  clampRepoSearchRefsScanLimit,
  REPO_SEARCH_REFS_DEFAULT_LIMIT,
  isRepoSearchRefsRequestLimit
} from '../../../../shared/git/refs/repo-search-limits'
import { searchBranchRefSnapshot, snapshotRemoteNames } from '../snapshot/branch-ref-snapshot'
import { searchLegacyBaseRefDetails } from './repo-legacy-ref-search'
import type { LocalGitExecOptions } from './repo-default-base-ref'
import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'

export async function searchBaseRefs(
  path: string,
  query: string,
  limit = REPO_SEARCH_REFS_DEFAULT_LIMIT
): Promise<string[]> {
  if (!isRepoSearchRefsRequestLimit(limit)) {
    return []
  }
  const boundedLimit = clampRepoSearchRefsLimit(limit)
  return (await searchBaseRefDetails(path, query, boundedLimit)).map((entry) => entry.refName)
}

export async function searchBaseRefDetails(
  path: string,
  query: string,
  limit = REPO_SEARCH_REFS_DEFAULT_LIMIT,
  includeQualifiedRefs = true,
  git: LocalGitExecOptions = {},
  options: { rejectOnFailure?: boolean } = {}
): Promise<BaseRefSearchResult[]> {
  if (!isRepoSearchRefsRequestLimit(limit)) {
    return []
  }
  if (!includeQualifiedRefs) {
    return searchLegacyBaseRefDetails(path, query, limit, git)
  }
  try {
    return await searchBranchRefSnapshot(path, query, clampRepoSearchRefsScanLimit(limit), git)
  } catch (err) {
    // A stopped WSL distro is the user's to see, not an empty branch list.
    if (options.rejectOnFailure || err instanceof WslDistroStoppedError) {
      throw err
    }
    console.warn('[searchBaseRefs] branch snapshot failed', { path, err })
    return []
  }
}

export async function listRemoteNames(
  path: string,
  options: LocalGitExecOptions = {}
): Promise<string[]> {
  try {
    return await snapshotRemoteNames(path, options)
  } catch {
    return []
  }
}
