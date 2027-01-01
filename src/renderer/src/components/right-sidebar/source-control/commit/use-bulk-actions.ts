import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { toast } from 'sonner'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { translate } from '@/i18n/i18n'
import { failureToastText } from '@/runtime/errors/ipc-error'
import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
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
} from '#shared/source-control/listing/source-control-discard-all-sequence'
import type {
  SourceControlDisplaySectionId,
  SourceControlEntryGroups
} from '#shared/source-control/listing/source-control-section-order'
import type { FlatEntry } from '../listing/use-selection'
import type { GitStageWorktreeScope } from '#shared/git/paths/git-stage-worktree-scope'
import { runWithFinally } from '@/lib/run-with-finally'
import { saveEditorsBeforeStage } from './git-path-mutation-editor-hold'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'

/** Owns the panel's busy state and selection; `begin` returns null for a worktree the panel no longer shows. */
export type SourceControlBulkOperation = {
  begin: (worktreeId: string | null, kind: 'stage' | 'unstage' | 'discard') => number | null
  finish: (operation: number | null) => void
  clearSelection: (operation: number | null) => void
}

/** Handlers run with void; catch Git failures to avoid silent unhandled rejections. */
function reportBulkMutationFailure(error: unknown): void {
  console.error('[SourceControl] bulk stage/unstage failed', error)
  toast.error(
    ...failureToastText(
      isBackendOutcomeUnknown(error),
      translate(
        'auto.components.right.sidebar.use.source.control.bulk.actions.2f67630884',
        'Bulk stage/unstage failed'
      ),
      readGitCommandFailureMessage(error)
    )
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
  const [bulkKind, setBulkKind] = useState<'stage' | 'unstage' | 'discard' | null>(null)
  const isExecutingBulk = bulkKind !== null
  // Reset during render so switches never paint the previous worktree's busy state.
  const [bulkActionsWorktreeId, setBulkActionsWorktreeId] = useState(activeWorktreeId)
  if (bulkActionsWorktreeId !== activeWorktreeId) {
    setBulkActionsWorktreeId(activeWorktreeId)
    setBulkKind(null)
  }
  // A switch invalidates in-flight work so its completion cannot touch the new worktree's selection or busy flag.
  const bulkOperationRef = useRef(0)
  const bulkWorktreeIdRef = useRef(activeWorktreeId)
  useLayoutEffect(() => {
    if (bulkWorktreeIdRef.current === activeWorktreeId) {
      return
    }
    bulkWorktreeIdRef.current = activeWorktreeId
    bulkOperationRef.current += 1
  }, [activeWorktreeId])
  const bulkOperation = useMemo<SourceControlBulkOperation>(
    () => ({
      begin: (worktreeId, kind) => {
        if (bulkWorktreeIdRef.current !== worktreeId) {
          return null
        }
        const operation = ++bulkOperationRef.current
        setBulkKind(kind)
        return operation
      },
      finish: (operation) => {
        if (bulkOperationRef.current === operation) {
          setBulkKind(null)
        }
      },
      clearSelection: (operation) => {
        if (bulkOperationRef.current === operation) {
          clearSelection()
        }
      }
    }),
    [clearSelection]
  )
  const { bulkStagePaths, bulkUnstagePaths } = useSelectedPaths(selectedKeys, flatEntriesByKey)
  const selectedKeySet = selectedKeys

  const runBulkOperation = useCallback(
    async (kind: 'stage' | 'unstage', work: (context: RuntimeGitContext) => Promise<void>) => {
      if (!worktreePath || isExecutingBulk) {
        return
      }
      const operation = bulkOperation.begin(activeWorktreeId, kind)
      if (operation === null) {
        return
      }
      await runWithFinally(
        async () => {
          try {
            await work({
              // Route staging through workspace ownership rather than focused runtime.
              target: requireGitOwnerTarget(activeRepoTarget),
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId: sourceControlConnectionId(sourceControlScope, activeWorktreeId ?? null)
            })
            await refreshActiveGitStatusAfterMutation()
            bulkOperation.clearSelection(operation)
          } catch (error) {
            reportBulkMutationFailure(error)
            // A stale row may be what failed.
            await refreshActiveGitStatusAfterMutation()
          }
        },
        () => {
          bulkOperation.finish(operation)
        }
      )
    },
    [
      sourceControlScope,
      activeRepoTarget,
      activeWorktreeId,
      bulkOperation,
      isExecutingBulk,
      refreshActiveGitStatusAfterMutation,
      worktreePath
    ]
  )

  const handleBulkUnstage = useCallback(async () => {
    if (bulkUnstagePaths.length === 0) {
      return
    }
    await runBulkOperation('unstage', (context) =>
      bulkUnstageRuntimeGitPaths(context, bulkUnstagePaths)
    )
  }, [bulkUnstagePaths, runBulkOperation])

  // Scopes replace explicit paths; only the host can enumerate changes beyond the listing cap.
  const stagePaths = useCallback(
    async (paths: readonly string[], scope?: GitStageWorktreeScope) => {
      if (paths.length === 0 && !scope) {
        return
      }
      await runBulkOperation('stage', async (context) => {
        if (activeWorktreeId && worktreePath) {
          await saveEditorsBeforeStage(
            {
              worktreeId: activeWorktreeId,
              worktreePath,
              repoTarget: activeRepoTarget,
              connectionId: context.connectionId
            },
            scope ? 'all' : paths
          )
        }
        await (scope
          ? stageRuntimeGitWorktreeScope(context, scope)
          : bulkStageRuntimeGitPaths(context, [...paths]))
      })
    },
    [activeRepoTarget, activeWorktreeId, runBulkOperation, worktreePath]
  )

  const handleBulkStage = useCallback(
    () => stagePaths(bulkStagePaths),
    [bulkStagePaths, stagePaths]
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
      if (paths.length === 0) {
        return
      }
      await runBulkOperation('unstage', (context) =>
        bulkUnstageRuntimeGitPaths(context, [...paths])
      )
    },
    [runBulkOperation]
  )

  const handleStageAllPrimary = useStageAllPrimary(grouped, isStatusTruncated, stagePaths)

  // Stage hidden changes after the capped prefix leaves no usable row/primary Stage All action.
  const handleStageWorktreeChanges = useCallback(() => stagePaths([], 'all'), [stagePaths])

  return {
    isStaging: bulkKind === 'stage',
    isExecutingBulk,
    bulkOperation,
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
