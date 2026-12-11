import { useCallback } from 'react'
import type { NestedRepositoryIndexAction } from '../../../../../../shared/git/status/nested-repository-status-types'
import type { GitStageWorktreeScope } from '../../../../../../shared/git/paths/git-stage-worktree-scope'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import { translate } from '@/i18n/i18n'

/** Mutating calls for one nested repository; every call refreshes that repository's status on success. */
export function useNestedRepositoryMutations({
  enabled,
  rootPath,
  refreshRepository
}: {
  enabled: boolean
  rootPath: string | null
  refreshRepository: (repositoryPath: string) => Promise<void>
}) {
  const indexPaths = useCallback(
    async (
      repositoryPath: string,
      filePaths: readonly string[],
      action: NestedRepositoryIndexAction,
      options?: { scope?: GitStageWorktreeScope }
    ): Promise<void> => {
      if (!enabled || !rootPath || (filePaths.length === 0 && !options?.scope)) {
        return
      }
      await window.api.git.nestedIndex({
        rootPath,
        repositoryPath,
        filePaths: [...filePaths],
        action,
        ...(options?.scope ? { scope: options.scope } : {})
      })
      await refreshRepository(repositoryPath)
    },
    [enabled, refreshRepository, rootPath]
  )

  const commit = useCallback(
    async (
      repositoryPath: string,
      message: string
    ): Promise<{ success: boolean; error?: string }> => {
      if (!enabled || !rootPath) {
        return {
          success: false,
          error: translate(
            'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitUnavailable',
            'Nested repository commits are unavailable here.'
          )
        }
      }
      const result = await window.api.git.nestedCommit({ rootPath, repositoryPath, message })
      await refreshRepository(repositoryPath)
      return result
    },
    [enabled, refreshRepository, rootPath]
  )

  const resolveConflict = useCallback(
    async (
      repositoryPath: string,
      filePath: string,
      resolution: ConflictResolution
    ): Promise<void> => {
      if (!enabled || !rootPath) {
        return
      }
      await window.api.git.nestedResolveConflict({
        rootPath,
        repositoryPath,
        filePath,
        resolution
      })
      await refreshRepository(repositoryPath)
    },
    [enabled, refreshRepository, rootPath]
  )

  const push = useCallback(
    async (repositoryPath: string): Promise<void> => {
      if (!enabled || !rootPath) {
        return
      }
      await window.api.git.nestedPush({ rootPath, repositoryPath })
      await refreshRepository(repositoryPath)
    },
    [enabled, refreshRepository, rootPath]
  )

  const generateCommitMessage = useCallback(
    async (repositoryPath: string) => {
      if (!enabled || !rootPath) {
        return {
          success: false as const,
          error: translate(
            'auto.components.right.sidebar.SourceControl.nestedRepositoryCommitGenerationUnavailable',
            'Commit message generation is unavailable here.'
          )
        }
      }
      return window.api.git.nestedGenerateCommitMessage({ rootPath, repositoryPath })
    },
    [enabled, rootPath]
  )

  const cancelGenerateCommitMessage = useCallback(
    async (repositoryPath: string): Promise<void> => {
      if (!enabled || !rootPath) {
        return
      }
      await window.api.git.nestedCancelGenerateCommitMessage({ rootPath, repositoryPath })
    },
    [enabled, rootPath]
  )

  return {
    indexPaths,
    commit,
    resolveConflict,
    push,
    generateCommitMessage,
    cancelGenerateCommitMessage
  }
}
