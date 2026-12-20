import { selectedWorktreeChanges } from '../../../../../../shared/git/paths/git-worktree-change'
import { useCallback, useMemo, useState } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toast } from 'sonner'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { translate } from '@/i18n/i18n'
import { readGitCommandFailureMessage } from './git-command-failure-message'
import {
  bulkStageRuntimeGitPaths,
  bulkUnstageRuntimeGitPaths,
  stageRuntimeGitWorktreeScope
} from '@/runtime/source-control/git/runtime-git-working-tree-client'
import {
  getStageAllPaths,
  getUnstageAllPaths,
  isStageableStatusEntry
} from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import type {
  SourceControlDisplaySectionId,
  SourceControlEntryGroups
} from '../../../../../../shared/source-control/listing/source-control-section-order'
import type { FlatEntry } from '../listing/use-selection'
import type { GitStageWorktreeScope } from '../../../../../../shared/git/paths/git-stage-worktree-scope'
import { runWithFinally } from '@/lib/run-with-finally'

/** Handlers run with void; catch Git failures to avoid silent unhandled rejections. */
function reportBulkMutationFailure(error: unknown): void {
  console.error('[SourceControl] bulk stage/unstage failed', error)
  toast.error(
    translate(
      'auto.components.right.sidebar.use.source.control.bulk.actions.2f67630884',
      'Bulk stage/unstage failed'
    ),
    { description: readGitCommandFailureMessage(error) }
  )
}

export function useSourceControlBulkActions({
  selectedKeys,
  flatEntriesByKey,
  activeRepoTarget,
  activeWorktreeId,
  worktreePath,
  grouped,
  isStatusTruncated,
  clearSelection,
  refreshActiveGitStatusAfterMutation
}: {
  selectedKeys: ReadonlySet<string>
  flatEntriesByKey: ReadonlyMap<string, FlatEntry>
  activeRepoTarget: RuntimeClientTarget | null
  activeWorktreeId: string | null
  worktreePath: string | null
  grouped: SourceControlEntryGroups
  /** The status read hit its entry cap, so `grouped` holds only the first rows. */
  isStatusTruncated: boolean
  clearSelection: () => void
  refreshActiveGitStatusAfterMutation: () => Promise<void>
}) {
  const sourceControlScope = useSourceControlScope()
  const [isExecutingBulk, setIsExecutingBulk] = useState(false)
  // Reset during render so switches never paint the previous worktree's busy state.
  const [bulkActionsWorktreeId, setBulkActionsWorktreeId] = useState(activeWorktreeId)
  if (bulkActionsWorktreeId !== activeWorktreeId) {
    setBulkActionsWorktreeId(activeWorktreeId)
    setIsExecutingBulk(false)
  }
  const { bulkStagePaths, bulkUnstagePaths } = useSelectedPaths(selectedKeys, flatEntriesByKey)
  const selectedKeySet = selectedKeys

  const handleBulkStage = useCallback(async () => {
    if (!worktreePath || isExecutingBulk || bulkStagePaths.length === 0) {
      return
    }
    setIsExecutingBulk(true)
    await runWithFinally(
      async () => {
        try {
          const connectionId = sourceControlConnectionId(
            sourceControlScope,
            activeWorktreeId ?? null
          )
          await bulkStageRuntimeGitPaths(
            {
              // Route staging through workspace ownership rather than focused runtime.
              target: requireGitOwnerTarget(activeRepoTarget),
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId
            },
            selectedWorktreeChanges(bulkStagePaths, grouped.unstaged)
          )
          await refreshActiveGitStatusAfterMutation()
          clearSelection()
        } catch (error) {
          reportBulkMutationFailure(error)
        }
      },
      () => {
        setIsExecutingBulk(false)
      }
    )
  }, [
    activeRepoTarget,
    worktreePath,
    bulkStagePaths,
    grouped.unstaged,
    clearSelection,
    activeWorktreeId,
    isExecutingBulk,
    refreshActiveGitStatusAfterMutation,
    sourceControlScope
  ])

  const handleBulkUnstage = useCallback(async () => {
    if (!worktreePath || isExecutingBulk || bulkUnstagePaths.length === 0) {
      return
    }
    setIsExecutingBulk(true)
    await runWithFinally(
      async () => {
        try {
          const connectionId = sourceControlConnectionId(
            sourceControlScope,
            activeWorktreeId ?? null
          )
          await bulkUnstageRuntimeGitPaths(
            {
              // Route unstaging through workspace ownership rather than focused runtime.
              target: requireGitOwnerTarget(activeRepoTarget),
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId
            },
            bulkUnstagePaths
          )
          await refreshActiveGitStatusAfterMutation()
          clearSelection()
        } catch (error) {
          reportBulkMutationFailure(error)
        }
      },
      () => {
        setIsExecutingBulk(false)
      }
    )
  }, [
    activeRepoTarget,
    worktreePath,
    bulkUnstagePaths,
    clearSelection,
    activeWorktreeId,
    isExecutingBulk,
    refreshActiveGitStatusAfterMutation,
    sourceControlScope
  ])

  // Scopes replace explicit paths; only the host can enumerate changes beyond the listing cap.
  const stagePaths = useCallback(
    async (paths: readonly string[], scope?: GitStageWorktreeScope) => {
      if (!worktreePath || isExecutingBulk || (paths.length === 0 && !scope)) {
        return
      }
      setIsExecutingBulk(true)
      await runWithFinally(
        async () => {
          try {
            const context = {
              // Route staging through workspace ownership rather than focused runtime.
              target: requireGitOwnerTarget(activeRepoTarget),
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId: sourceControlConnectionId(sourceControlScope, activeWorktreeId ?? null)
            }
            await (scope
              ? stageRuntimeGitWorktreeScope(context, scope)
              : bulkStageRuntimeGitPaths(context, selectedWorktreeChanges(paths, grouped.unstaged)))
            await refreshActiveGitStatusAfterMutation()
            clearSelection()
          } catch (error) {
            reportBulkMutationFailure(error)
          }
        },
        () => {
          setIsExecutingBulk(false)
        }
      )
    },
    [
      sourceControlScope,
      grouped.unstaged,
      activeRepoTarget,
      activeWorktreeId,
      clearSelection,
      isExecutingBulk,
      refreshActiveGitStatusAfterMutation,
      worktreePath
    ]
  )

  const handleStageAllPaths = useCallback(
    (paths: readonly string[]) => stagePaths(paths),
    [stagePaths]
  )

  // Resolve all on the host because a capped listing omits changes.
  const handleStageSectionPaths = useCallback(
    (sectionId: SourceControlDisplaySectionId, paths: readonly string[]) =>
      stagePaths(paths, isStatusTruncated && sectionId === 'unstaged' ? 'all' : undefined),
    [isStatusTruncated, stagePaths]
  )

  const handleUnstagePaths = useCallback(
    async (paths: readonly string[]) => {
      if (!worktreePath || isExecutingBulk || paths.length === 0) {
        return
      }
      setIsExecutingBulk(true)
      await runWithFinally(
        async () => {
          try {
            const connectionId = sourceControlConnectionId(
              sourceControlScope,
              activeWorktreeId ?? null
            )
            await bulkUnstageRuntimeGitPaths(
              {
                // Route unstaging through workspace ownership rather than focused runtime.
                target: requireGitOwnerTarget(activeRepoTarget),
                worktreeId: activeWorktreeId,
                worktreePath,
                connectionId
              },
              [...paths]
            )
            await refreshActiveGitStatusAfterMutation()
            clearSelection()
          } catch (error) {
            reportBulkMutationFailure(error)
          }
        },
        () => {
          setIsExecutingBulk(false)
        }
      )
    },
    [
      sourceControlScope,
      activeRepoTarget,
      activeWorktreeId,
      clearSelection,
      isExecutingBulk,
      refreshActiveGitStatusAfterMutation,
      worktreePath
    ]
  )

  const handleStageAllPrimary = useStageAllPrimary(grouped, isStatusTruncated, stagePaths)

  // Stage hidden changes after the capped prefix leaves no usable row/primary Stage All action.
  const handleStageWorktreeChanges = useCallback(() => stagePaths([], 'all'), [stagePaths])

  return {
    isExecutingBulk,
    setIsExecutingBulk,
    bulkStagePaths,
    bulkUnstagePaths,
    selectedKeySet,
    handleBulkStage,
    handleBulkUnstage,
    handleStageAllPaths,
    handleStageSectionPaths,
    handleUnstagePaths,
    handleStageAllPrimary,
    handleStageWorktreeChanges
  }
}

function useStageAllPrimary(
  grouped: SourceControlEntryGroups,
  isStatusTruncated: boolean,
  stagePaths: (paths: readonly string[], scope?: GitStageWorktreeScope) => Promise<void>
) {
  // Stage is deliberately absent from DropdownActionKind, so it bypasses that dispatcher.
  return useCallback(async (): Promise<void> => {
    const filePaths = [
      ...getStageAllPaths(grouped.unstaged, 'unstaged'),
      ...getStageAllPaths(grouped.untracked, 'untracked')
    ]
    await stagePaths(filePaths, isStatusTruncated ? 'all' : undefined)
  }, [grouped, isStatusTruncated, stagePaths])
}

function useSelectedPaths(
  selectedKeys: ReadonlySet<string>,
  flatEntriesByKey: ReadonlyMap<string, FlatEntry>
) {
  const selectedEntries = useMemo(
    () =>
      Array.from(selectedKeys)
        .map((key) => flatEntriesByKey.get(key))
        .filter((entry): entry is FlatEntry => Boolean(entry)),
    [selectedKeys, flatEntriesByKey]
  )

  const bulkStagePaths = useMemo(
    () =>
      selectedEntries
        .filter((entry) => isStageableStatusEntry(entry.entry))
        .map((entry) => entry.entry.path),
    [selectedEntries]
  )

  const bulkUnstagePaths = useMemo(
    () => getUnstageAllPaths(selectedEntries.map((entry) => entry.entry)),
    [selectedEntries]
  )
  return { bulkStagePaths, bulkUnstagePaths }
}
