import { resolve } from 'node:path'
import {
  canonicalizePathForContainment,
  isDescendantOrEqualAsync
} from '../../filesystem/local-file-io/filesystem-path-containment'

export class NestedRepositoryOutsideRootError extends Error {
  constructor() {
    super('Access denied: repository is outside the scanned worktree')
  }
}

/** Canonical authorizing root; realpath also resolves a junction or symlink alias. */
export function canonicalNestedRepositoryRoot(rootPath: string): Promise<string> {
  return canonicalizePathForContainment(resolve(rootPath))
}

/** Absolute nested-repository path, refusing anything that escapes the authorizing worktree. */
export async function resolveNestedRepositoryPath(
  rootPath: string,
  repositoryPath: string
): Promise<string> {
  return resolveNestedRepositoryPathFromCanonicalRoot(
    await canonicalNestedRepositoryRoot(rootPath),
    repositoryPath
  )
}

/** Same check for callers that resolve many repositories under one already-canonical root. */
export async function resolveNestedRepositoryPathFromCanonicalRoot(
  canonicalRoot: string,
  repositoryPath: string
): Promise<string> {
  // Follow links before comparing: `root/link -> outside` must not authorize Git in `outside`.
  const canonicalRepository = await canonicalizePathForContainment(resolve(repositoryPath))
  if (!(await isDescendantOrEqualAsync(canonicalRepository, canonicalRoot))) {
    throw new NestedRepositoryOutsideRootError()
  }
  return canonicalRepository
}
