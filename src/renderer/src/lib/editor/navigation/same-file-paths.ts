import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike
} from '#shared/file-access/cross-platform-path'

/** Compares two file paths across POSIX/Windows slash styles and Windows drive-letter casing. */
export function areSameFilePaths(a: string, b: string, worktreePath?: string): boolean {
  if (a === b) {
    return true
  }
  // Why: on POSIX a backslash is a file-name character; without a root, an absolute POSIX path still proves the style.
  const separatorRoot = worktreePath ?? [a, b].find((path) => path.startsWith('/'))
  const foldBackslashes = !separatorRoot || isWindowsAbsolutePathLike(separatorRoot)
  const normA = foldBackslashes ? a.replace(/\\/g, '/') : a
  const normB = foldBackslashes ? b.replace(/\\/g, '/') : b
  if (normA === normB) {
    return true
  }
  const caseInsensitive =
    isCaseInsensitiveRuntimeRoot(worktreePath ?? '') ||
    isCaseInsensitiveRuntimeRoot(normA) ||
    isCaseInsensitiveRuntimeRoot(normB)
  return caseInsensitive && normA.toLowerCase() === normB.toLowerCase()
}
