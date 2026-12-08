import { realpath } from 'node:fs/promises'
import { describeCreatedWorktree } from '../../../git/worktrees/catalog/worktree-listing'
import { listWorktreesSharedStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
// Import directly because suites mock the worktree barrel wholesale.
import { WORKTREE_LIST_TIMEOUT_MS } from '../../../git/worktrees/worktree-operation-options'
import type { GitWorktreeExecOptions } from '../../../git/worktrees/worktree-operation-options'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'

export function findCreatedWorktree<T extends { path: string; branch?: string }>(
  worktrees: readonly T[],
  requestedPath: string,
  branchName: string,
  platform = process.platform
): T | undefined {
  const direct = worktrees.find((worktree) =>
    areWorktreePathsEqual(worktree.path, requestedPath, platform)
  )
  if (direct) {
    return direct
  }

  return worktrees.find((worktree) => worktree.branch === `refs/heads/${branchName}`)
}

/** Git lists the physical checkout; the create request may keep the symlinked spelling. */
export async function findCreatedWorktreeByPhysicalPath<T extends { path: string }>(
  worktrees: readonly T[],
  requestedPath: string,
  platform = process.platform,
  resolveRealpath: (path: string) => Promise<string> = realpath
): Promise<T | undefined> {
  let physicalRequested: string
  try {
    physicalRequested = await resolveRealpath(requestedPath)
  } catch {
    return undefined
  }
  if (physicalRequested === requestedPath) {
    return undefined
  }
  for (const worktree of worktrees) {
    try {
      if (
        areWorktreePathsEqual(await resolveRealpath(worktree.path), physicalRequested, platform)
      ) {
        return worktree
      }
    } catch {
      // A checkout removed since the listing cannot match.
    }
  }
  return undefined
}

export type CreatedWorktreeResolution = {
  created: GitWorktreeInfo
  /** Rows `git worktree list` returned; empty when the direct read found the worktree. */
  worktrees: readonly GitWorktreeInfo[]
  /** Whether `worktrees` is the repo's whole listing, and so usable as its authorized-root set. */
  listingComplete: boolean
}

/** Preserve this wording for classifyWorkspaceCreateError. */
export function createdWorktreeNotFoundError(worktreePath: string, branchName: string): Error {
  return new Error(
    `Worktree created but not found in listing: ${worktreePath} (branch ${branchName})`
  )
}

/** A failed direct read still leaves the listing a chance to verify the create. */
const MIN_CREATED_WORKTREE_LIST_FALLBACK_MS = 5_000

/** Verify the new checkout directly; listing every existing worktree is only a fallback. */
export async function resolveCreatedWorktree(
  repoPath: string,
  worktreePath: string,
  branchName: string,
  options?: GitWorktreeExecOptions
): Promise<CreatedWorktreeResolution> {
  const startedAt = Date.now()
  let directReadError: Error | undefined
  try {
    const created = options
      ? await describeCreatedWorktree(repoPath, worktreePath, branchName, options)
      : await describeCreatedWorktree(repoPath, worktreePath, branchName)
    if (created) {
      return { created, worktrees: [], listingComplete: false }
    }
  } catch (err) {
    directReadError = err instanceof Error ? err : new Error(String(err))
  }

  const remainingMs = Math.max(
    (options?.timeout ?? WORKTREE_LIST_TIMEOUT_MS) - (Date.now() - startedAt),
    MIN_CREATED_WORKTREE_LIST_FALLBACK_MS
  )
  let listingError: Error | undefined
  try {
    const worktrees = await listWorktreesSharedStrict(repoPath, {
      ...options,
      timeout: options?.timeout ?? remainingMs
    })
    const created =
      findCreatedWorktree(worktrees, worktreePath, branchName) ??
      (await findCreatedWorktreeByPhysicalPath(worktrees, worktreePath))
    if (created) {
      return { created, worktrees, listingComplete: true }
    }
  } catch (err) {
    listingError = err instanceof Error ? err : new Error(String(err))
  }
  if (listingError) {
    if (directReadError) {
      console.warn('[worktrees:create] created-worktree recovery also failed', {
        err: directReadError,
        worktreePath
      })
    }
    throw listingError
  }
  const notFound = createdWorktreeNotFoundError(worktreePath, branchName)
  if (directReadError) {
    throw new Error(`${notFound.message}: ${directReadError.message}`, { cause: directReadError })
  }
  throw notFound
}
