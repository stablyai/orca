import { resolve } from 'node:path'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'

export class NestedRepositoryOutsideRootError extends Error {
  constructor() {
    super('Access denied: repository is outside the scanned worktree')
  }
}

/** Absolute nested-repository path, refusing anything that escapes the authorizing worktree. */
export function resolveNestedRepositoryPath(rootPath: string, repositoryPath: string): string {
  const absolutePath = resolve(repositoryPath)
  if (!isDescendantOrEqualExact(absolutePath, rootPath)) {
    throw new NestedRepositoryOutsideRootError()
  }
  return absolutePath
}
