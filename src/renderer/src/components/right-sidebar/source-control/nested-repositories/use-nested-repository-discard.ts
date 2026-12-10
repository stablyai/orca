import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type {
  NestedRepositoryIndexAction,
  NestedRepositoryStatusEntry
} from '../../../../../../shared/git/status/nested-repository-status-types'
import { getDiscardAllPaths } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import {
  notifyEditorExternalFileChange,
  requestEditorSaveQuiesce,
  type EditorPathMutationTarget
} from '../../../editor/autosave/editor-autosave'
import type { NestedRepository } from './nested-repository-scan'

export type PendingNestedDiscard =
  | { kind: 'entry'; repository: NestedRepository; entry: GitStatusEntry }
  | { kind: 'repository'; repository: NestedRepository; paths: readonly string[] }
  | { kind: 'folder'; repository: NestedRepository; paths: readonly string[]; label: string }

/** Discard changes in nested repositories, mirroring the main list's quiesce-then-mutate flow. */
export function useNestedRepositoryDiscard({
  worktreeId,
  worktreePath,
  statuses,
  indexPaths
}: {
  worktreeId: string
  worktreePath: string
  statuses: Record<string, NestedRepositoryStatusEntry>
  indexPaths: (
    repositoryPath: string,
    filePaths: readonly string[],
    action: NestedRepositoryIndexAction
  ) => Promise<void>
}) {
  const [pendingDiscard, setPendingDiscard] = useState<PendingNestedDiscard | null>(null)
  // Reset during render so a worktree switch cannot confirm its predecessor's discard.
  const [pendingDiscardWorktreeId, setPendingDiscardWorktreeId] = useState(worktreeId)
  if (pendingDiscardWorktreeId !== worktreeId) {
    setPendingDiscardWorktreeId(worktreeId)
    setPendingDiscard(null)
  }

  // Hold autosaves of open nested files so a delayed write cannot recreate a discarded change.
  const editorTargetFor = useCallback(
    (repository: NestedRepository, filePath: string): EditorPathMutationTarget => ({
      worktreeId,
      worktreePath,
      relativePath: `${repository.relativePath}/${filePath}`,
      runtimeEnvironmentId: null
    }),
    [worktreeId, worktreePath]
  )

  const quiesceEditorSaves = useCallback(
    async (targets: readonly EditorPathMutationTarget[]): Promise<(() => void)[]> => {
      const settled = await Promise.allSettled(
        targets.map((target) => requestEditorSaveQuiesce(target))
      )
      const releases = settled.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      const failed = settled.find((result) => result.status === 'rejected')
      // If any path cannot quiesce, stop the whole discard and release the holds already taken.
      if (failed) {
        for (const release of releases) {
          release()
        }
        throw failed.reason
      }
      return releases
    },
    []
  )

  const performDiscard = useCallback(
    async (pending: PendingNestedDiscard): Promise<void> => {
      const { repository } = pending
      const entries = statuses[repository.path]?.status?.entries ?? []
      // Staged paths unstage first; only then can the working tree be restored without a staged delta surviving.
      const stagedPaths = pending.kind === 'repository' ? getDiscardAllPaths(entries, 'staged') : []
      const filePaths =
        pending.kind === 'entry'
          ? [pending.entry.path]
          : pending.kind === 'folder'
            ? [...pending.paths]
            : [...new Set([...stagedPaths, ...getDiscardAllPaths(entries, 'unstaged')])]
      if (filePaths.length === 0) {
        return
      }
      const targets = filePaths.map((filePath) => editorTargetFor(repository, filePath))
      const releases = await quiesceEditorSaves(targets)
      await runWithFinally(
        async () => {
          if (stagedPaths.length > 0) {
            await indexPaths(repository.path, stagedPaths, 'unstage')
          }
          await indexPaths(repository.path, filePaths, 'discard')
          for (const target of targets) {
            notifyEditorExternalFileChange(target)
          }
        },
        () => {
          for (const release of releases) {
            release()
          }
        }
      )
    },
    [editorTargetFor, indexPaths, quiesceEditorSaves, statuses]
  )

  const requestDiscardEntry = useCallback((repository: NestedRepository, entry: GitStatusEntry) => {
    setPendingDiscard({ kind: 'entry', repository, entry })
  }, [])

  const requestDiscardRepository = useCallback(
    (repository: NestedRepository) => {
      const entries = statuses[repository.path]?.status?.entries ?? []
      const paths = [
        ...new Set([
          ...getDiscardAllPaths(entries, 'staged'),
          ...getDiscardAllPaths(entries, 'unstaged')
        ])
      ]
      if (paths.length === 0) {
        return
      }
      setPendingDiscard({ kind: 'repository', repository, paths })
    },
    [statuses]
  )

  const requestDiscardFolder = useCallback(
    (repository: NestedRepository, paths: readonly string[], label: string) => {
      if (paths.length === 0) {
        return
      }
      setPendingDiscard({ kind: 'folder', repository, paths: [...paths], label })
    },
    []
  )

  const cancelDiscard = useCallback(() => setPendingDiscard(null), [])

  const confirmDiscard = useCallback(() => {
    const pending = pendingDiscard
    if (!pending) {
      return
    }
    setPendingDiscard(null)
    void performDiscard(pending).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error))
    })
  }, [pendingDiscard, performDiscard])

  return {
    pendingDiscard,
    requestDiscardEntry,
    requestDiscardRepository,
    requestDiscardFolder,
    cancelDiscard,
    confirmDiscard
  }
}
