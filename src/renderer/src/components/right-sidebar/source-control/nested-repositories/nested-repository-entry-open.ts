import { joinPath } from '@/lib/path'
import { useAppStore } from '@/store'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepository } from './nested-repository-scan'

/** Open a nested repository file's diff, routing reads through the authorizing worktree. */
export function openNestedRepositoryEntry(
  worktreeId: string,
  worktreePath: string,
  repository: NestedRepository,
  entry: GitStatusEntry
): void {
  useAppStore
    .getState()
    .openDiff(
      worktreeId,
      joinPath(repository.path, entry.path),
      `${repository.relativePath}/${entry.path}`,
      detectLanguage(entry.path),
      entry.area === 'staged',
      {
        ...(entry.area === 'staged' && entry.status === 'renamed' && entry.oldPath
          ? { oldPath: entry.oldPath }
          : {}),
        nestedRepositoryDiff: {
          rootPath: repository.path,
          authorizationRootPath: worktreePath,
          relativePath: entry.path
        }
      }
    )
}
