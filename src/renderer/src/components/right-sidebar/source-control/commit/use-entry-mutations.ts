import { useCallback, useRef } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { BulkDiscardResult } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import {
  editorFileHoldKey,
  pathMutationHoldKeys
} from '@/components/editor/autosave/editor-autosave-holds'
import {
  notifyEditorExternalFileChange,
  requestEditorFileSave,
  requestEditorSaveQuiesce
} from '@/lib/editor/autosave/editor-autosave'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store'
import {
  bulkDiscardRuntimeGitPaths,
  bulkUnstageRuntimeGitPaths,
  discardRuntimeGitPath,
  resolveRuntimeGitConflict,
  stageRuntimeGitPath,
  unstageRuntimeGitPath
} from '@/runtime/source-control/git/runtime-git-working-tree-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import {
  dismissSourceControlEntryFailureToast,
  getShownSourceControlEntryFailure,
  showSourceControlEntryFailureToast
} from './source-control-entry-failure-toast'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  runGitPathMutationWithEditorsHeld,
  saveEditorsBeforeStage
} from './git-path-mutation-editor-hold'

export function useSourceControlEntryMutations({
  activeRepoTarget,
  activeWorktreeId,
  worktreePath,
  refreshActiveGitStatusAfterMutation
}: {
  activeRepoTarget: RuntimeClientTarget | null
  activeWorktreeId: string | null
  worktreePath: string | null
  refreshActiveGitStatusAfterMutation: () => Promise<void>
}) {
  // Name the callback so Retry can reenter the same attempt.
  const scope = useSourceControlScope()
  const runEntryMutation = useCallback(
    async function runEntryMutation(
      operation: 'stage' | 'unstage',
      filePath: string,
      mutate: (context: RuntimeGitContext, filePath: string) => Promise<void>
    ): Promise<void> {
      if (!worktreePath) {
        return
      }
      const earlierFailure = getShownSourceControlEntryFailure(activeWorktreeId)
      try {
        const connectionId = sourceControlConnectionId(scope, activeWorktreeId ?? null)
        await mutate(
          {
            // Route mutations through workspace ownership rather than focused runtime.
            target: requireGitOwnerTarget(activeRepoTarget),
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId
          },
          filePath
        )
      } catch (error) {
        console.error(`[SourceControl] ${operation} failed`, error)
        showSourceControlEntryFailureToast({
          operation,
          filePath,
          error,
          worktreeId: activeWorktreeId,
          worktreeName: worktreePath ? basename(worktreePath) : null,
          onRetry: () => {
            void runEntryMutation(operation, filePath, mutate)
          }
        })
        // The row may be stale, such as a file deleted since the last status read.
        await refreshActiveGitStatusAfterMutation()
        return
      }
      // An overlapping attempt may have failed while this one ran; leave its error up.
      dismissSourceControlEntryFailureToast(earlierFailure)
      // Refresh outside the mutation catch so its errors cannot be mislabeled as stage failures.
      await refreshActiveGitStatusAfterMutation()
    },
    [activeRepoTarget, worktreePath, activeWorktreeId, refreshActiveGitStatusAfterMutation, scope]
  )

  const handleStage = useCallback(
    (filePath: string): Promise<void> =>
      runEntryMutation('stage', filePath, async (context, path) => {
        if (activeWorktreeId && worktreePath) {
          await saveEditorsBeforeStage(
            {
              worktreeId: activeWorktreeId,
              worktreePath,
              repoTarget: activeRepoTarget,
              connectionId: context.connectionId
            },
            [path]
          )
        }
        await stageRuntimeGitPath(context, path)
      }),
    [activeRepoTarget, activeWorktreeId, runEntryMutation, worktreePath]
  )

  const handleUnstage = useCallback(
    (filePath: string, oldPath?: string): Promise<void> =>
      runEntryMutation(
        'unstage',
        filePath,
        oldPath
          ? (context, path) => bulkUnstageRuntimeGitPaths(context, [path, oldPath])
          : unstageRuntimeGitPath
      ),
    [runEntryMutation]
  )

  const resolvingConflictKeysRef = useRef(new Set<string>())
  const handleResolveConflict = useCallback(
    (entry: GitStatusEntry, resolution: ConflictResolution): Promise<void> => {
      // One resolution per file at a time: a second click could stage before an earlier delete lands.
      const resolvingKey = `${activeWorktreeId}\0${entry.path}`
      if (
        !activeWorktreeId ||
        !worktreePath ||
        !entry.conflictKind ||
        resolvingConflictKeysRef.current.has(resolvingKey)
      ) {
        return Promise.resolve()
      }
      // Staging drops Git's u record; tracking keeps the row's Resolved locally continuity.
      useAppStore.getState().trackConflictPath(activeWorktreeId, entry.path, entry.conflictKind)
      const editorTarget = {
        worktreeId: activeWorktreeId,
        worktreePath,
        relativePath: entry.path,
        runtimeEnvironmentId:
          activeRepoTarget?.kind === 'environment' ? activeRepoTarget.environmentId : null
      }
      const resolve = async (context: RuntimeGitContext, filePath: string): Promise<void> => {
        if (resolution !== 'keep_deletion') {
          // Same view match as autosave holds: every workspace's view of this physical file, not another host's.
          const current = useAppStore.getState()
          const keys = pathMutationHoldKeys(current, editorTarget)
          const dirtyFiles = current.openFiles.filter(
            (file) => file.isDirty && keys.has(editorFileHoldKey(current, file))
          )
          // Stage what the user sees: an unsaved resolution must reach disk before git add reads it.
          await Promise.all(dirtyFiles.map((file) => requestEditorFileSave({ fileId: file.id })))
          await resolveRuntimeGitConflict(context, filePath, resolution)
          return
        }
        // Hold autosave so an open tab cannot recreate the file the host removes.
        const releaseAutoSave = await requestEditorSaveQuiesce(editorTarget)
        await runWithFinally(
          async () => {
            await resolveRuntimeGitConflict(context, filePath, resolution)
            notifyEditorExternalFileChange(editorTarget)
          },
          () => {
            releaseAutoSave()
          }
        )
      }
      resolvingConflictKeysRef.current.add(resolvingKey)
      return runEntryMutation('stage', entry.path, resolve).finally(() => {
        resolvingConflictKeysRef.current.delete(resolvingKey)
      })
    },
    [activeRepoTarget, activeWorktreeId, runEntryMutation, worktreePath]
  )

  // Throw for bulk callers to aggregate; per-row callers report their own failures.
  const discardSingle = useCallback(
    async (filePath: string) => {
      if (!worktreePath || !activeWorktreeId) {
        return
      }
      const runtimeEnvironmentId =
        activeRepoTarget?.kind === 'environment' ? activeRepoTarget.environmentId : null
      // Hold pending autosaves so delayed writes cannot recreate edits after Git restores the file.
      const releaseAutoSave = await requestEditorSaveQuiesce({
        worktreeId: activeWorktreeId,
        worktreePath,
        relativePath: filePath,
        runtimeEnvironmentId
      })
      // Release in finally so every workspace holds autosave until Git finishes.
      await runWithFinally(
        async () => {
          const connectionId = sourceControlConnectionId(scope, activeWorktreeId)
          await discardRuntimeGitPath(
            {
              // Route discard through workspace ownership rather than focused runtime.
              target: requireGitOwnerTarget(activeRepoTarget),
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId
            },
            filePath
          )
          notifyEditorExternalFileChange({
            worktreeId: activeWorktreeId,
            worktreePath,
            relativePath: filePath,
            runtimeEnvironmentId
          })
        },
        () => {
          releaseAutoSave()
        }
      )
    },
    [activeRepoTarget, activeWorktreeId, scope, worktreePath]
  )

  const discardMany = useCallback(
    async (filePaths: string[]): Promise<BulkDiscardResult> => {
      if (!worktreePath || !activeWorktreeId) {
        return { refused: [] }
      }
      const connectionId = sourceControlConnectionId(scope, activeWorktreeId)
      return runGitPathMutationWithEditorsHeld(
        { worktreeId: activeWorktreeId, worktreePath, repoTarget: activeRepoTarget },
        filePaths,
        () =>
          bulkDiscardRuntimeGitPaths(
            {
              // Route discard through workspace ownership rather than focused runtime.
              target: requireGitOwnerTarget(activeRepoTarget),
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId
            },
            filePaths
          )
      )
    },
    [activeRepoTarget, activeWorktreeId, scope, worktreePath]
  )

  return {
    handleStage,
    handleUnstage,
    handleResolveConflict,
    discardSingle,
    discardMany
  }
}
