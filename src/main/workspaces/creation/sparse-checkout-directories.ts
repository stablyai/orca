import { isAbsoluteSparseDirectoryPath } from '../../../shared/worktree/creation/sparse-directory-paths'

export class InvalidSparseDirectoryError extends Error {
  constructor() {
    super('Sparse checkout directories must be repo-relative paths.')
  }
}

export function normalizeSparseDirectories(directories: string[]): string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const rawEntry of directories) {
    const entry = rawEntry.trim()
    // Why: absolute paths can look repo-relative after slash normalization.
    if (isAbsoluteSparseDirectoryPath(entry)) {
      throw new InvalidSparseDirectoryError()
    }
    const segments: string[] = []
    for (const segment of entry.replace(/\\/g, '/').split('/')) {
      if (segment === '..') {
        throw new InvalidSparseDirectoryError()
      }
      if (segment && segment !== '.') {
        segments.push(segment)
      }
    }
    const path = segments.join('/')
    // Why: saved output is normalized again, so reject paths that only become
    // drive paths or gain edge whitespace once './' segments are dropped.
    if (path !== path.trim() || isAbsoluteSparseDirectoryPath(path)) {
      throw new InvalidSparseDirectoryError()
    }
    if (!path || seen.has(path)) {
      continue
    }
    seen.add(path)
    normalized.push(path)
  }
  return normalized
}
