import { useCallback, useState } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { toast } from 'sonner'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { basename } from '@/lib/path'
import { discardStagedRuntimeGitPaths } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { translate } from '@/i18n/i18n'
import { failureToastText } from '@/runtime/errors/ipc-error'
import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import {
  getDiscardAllPaths,
  runDiscardAllForArea,
  type BulkDiscardResult,
  type DiscardAllArea
} from '#shared/source-control/listing/source-control-discard-all-sequence'
import { discardDeletesEntryFile } from './discard-confirmation'
import { readGitCommandFailureMessage } from './git-command-failure-message'
import {
  dismissSourceControlEntryFailureToast,
  getShownSourceControlEntryFailure,
  showSourceControlEntryFailureToast
} from './source-control-entry-failure-toast'
import type { PendingDiscardConfirmation } from './discard-dialog'
import type { SourceControlEntryGroups } from '#shared/source-control/listing/source-control-section-order'
import { runWithFinally } from '@/lib/run-with-finally'
import { runGitPathMutationWithEditorsHeld } from './git-path-mutation-editor-hold'
import type { SourceControlBulkOperation } from './use-bulk-actions'

export function useSourceControlDiscardConfirmation({
  activeRepoTarget,
  activeWorktreeId,
  worktreePath,
  grouped,
  isExecutingBulk,
  bulkOperation,
  discardMany,
  discardSingle,
  refreshActiveGitStatusAfterMutation
}: {
  activeRepoTarget: RuntimeClientTarget | null
  activeWorktreeId: string | null
  worktreePath: string | null
  grouped: SourceControlEntryGroups
  isExecutingBulk: boolean
  bulkOperation: SourceControlBulkOperation
  discardMany: (paths: string[]) => Promise<BulkDiscardResult>
  discardSingle: (path: string) => Promise<void>
  refreshActiveGitStatusAfterMutation: () => Promise<void>
}) {
  const scope = useSourceControlScope()
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscardConfirmation | null>(null)
  // Reset during render so a worktree switch cannot paint its predecessor's confirmation.
  const [pendingDiscardWorktreeId, setPendingDiscardWorktreeId] = useState(activeWorktreeId)
  if (pendingDiscardWorktreeId !== activeWorktreeId) {
    setPendingDiscardWorktreeId(activeWorktreeId)
    setPendingDiscard(null)
  }

  const handleDiscard = useCallback(
    async (entry: GitStatusEntry): Promise<void> => {
      const earlierFailure = getShownSourceControlEntryFailure(activeWorktreeId)
      // Catch only discard; later refresh failure must not claim a successful discard failed.
      try {
        await discardSingle(entry.path)
      } catch (error) {
        console.error('[SourceControl] discard failed', error)
        // Bulk callers aggregate discardSingle failures into their own single toast.
        showSourceControlEntryFailureToast({
          operation: 'discard',
          filePath: entry.path,
          deletesFile: discardDeletesEntryFile(entry),
          error,
          worktreeId: activeWorktreeId,
          worktreeName: worktreePath ? basename(worktreePath) : null
        })
        if (isBackendOutcomeUnknown(error)) {
          await refreshActiveGitStatusAfterMutation()
        }
        return
      }
      dismissSourceControlEntryFailureToast(earlierFailure)
      await refreshActiveGitStatusAfterMutation()
    },
    [activeWorktreeId, discardSingle, refreshActiveGitStatusAfterMutation, worktreePath]
  )

  // Bulk discard preserves unresolved/local resolutions; shared sequencing also supports older SSH per-file fallback.
  const handleRevertAllInArea = useCallback(
    async (area: DiscardAllArea, confirmedPaths?: readonly string[]) => {
      if (!worktreePath || !activeWorktreeId || isExecutingBulk) {
        return
      }
      const paths = confirmedPaths ? [...confirmedPaths] : getDiscardAllPaths(grouped[area], area)
      if (paths.length === 0) {
        return
      }
      const operation = bulkOperation.begin(activeWorktreeId, 'discard')
      await runWithFinally(
        async () => {
          const connectionId = sourceControlConnectionId(scope, activeWorktreeId)
          // Aggregate per-file errors into one toast rather than spamming partial failures.
          const errors: unknown[] = []
          const result = await runDiscardAllForArea(area, paths, {
            // Pending autosaves land first so the host's status read counts them as unstaged edits.
            discardStaged: (filePaths) =>
              runGitPathMutationWithEditorsHeld(
                { worktreeId: activeWorktreeId, worktreePath, repoTarget: activeRepoTarget },
                filePaths,
                () =>
                  discardStagedRuntimeGitPaths(
                    {
                      target: requireGitOwnerTarget(activeRepoTarget),
                      worktreeId: activeWorktreeId,
                      worktreePath,
                      connectionId
                    },
                    filePaths
                  ),
                ({ keptWorktreePaths }) => keptWorktreePaths
              ),
            discardMany,
            discardOne: discardSingle,
            onError: (error) => {
              errors.push(error)
              console.error('[SourceControl] discard-all failure', error)
            }
          })
          if (result.aborted) {
            toast.error(
              ...failureToastText(
                isBackendOutcomeUnknown(errors[0]),
                translate(
                  'auto.components.right.sidebar.SourceControl.discardStagedFailed',
                  'Could not discard staged changes'
                ),
                readGitCommandFailureMessage(errors[0])
              )
            )
          } else if (result.failed.length > 0) {
            // Limit bulk failures to the first error and sample paths so the toast stays readable.
            const ordinaryError = errors.find((error) => !isBackendOutcomeUnknown(error))
            const firstMsg = ordinaryError && readGitCommandFailureMessage(ordinaryError)
            const samplePaths = formatSamplePaths(result.failed)
            const description = firstMsg
              ? translate(
                  'auto.components.right.sidebar.SourceControl.discardFailedWithSample',
                  '{{error}} (e.g. {{paths}})',
                  { error: firstMsg, paths: samplePaths }
                )
              : samplePaths
            toast.error(
              ...failureToastText(
                errors.some(isBackendOutcomeUnknown),
                translate(
                  'auto.components.right.sidebar.SourceControl.discardFailed',
                  'Failed to discard {{count}} files',
                  {
                    count: result.failed.length,
                    defaultValue_one: 'Failed to discard {{count}} file'
                  }
                ),
                description,
                description
              )
            )
          }
          if (result.kept.length > 0) {
            toast.info(
              translate(
                'auto.components.right.sidebar.SourceControl.discardStagedKeptWorktree',
                'Unstaged {{count}} files without changing their working copies',
                {
                  count: result.kept.length,
                  defaultValue_one: 'Unstaged {{count}} file without changing its working copy'
                }
              ),
              { description: formatSamplePaths(result.kept) }
            )
          }
          // An aborted staged discard may have unstaged paths before it failed, so refresh anyway.
          await refreshActiveGitStatusAfterMutation()
          if (!result.aborted) {
            bulkOperation.clearSelection(operation)
          }
        },
        () => {
          bulkOperation.finish(operation)
        }
      )
    },
    [
      scope,
      activeRepoTarget,
      worktreePath,
      activeWorktreeId,
      grouped,
      isExecutingBulk,
      bulkOperation,
      discardMany,
      discardSingle,
      refreshActiveGitStatusAfterMutation
    ]
  )

  const askToDiscardPaths = useCallback(
    (area: DiscardAllArea, paths: readonly string[]): void => {
      // A staged rename discards two paths, but it is one file in the list.
      const renamedFrom = new Set(
        area === 'staged'
          ? grouped.staged
              .filter(({ status }) => status === 'renamed')
              .map(({ oldPath }) => oldPath)
          : []
      )
      const fileCount = paths.filter((path) => !renamedFrom.has(path)).length
      setPendingDiscard({ kind: 'area', area, paths: [...paths], fileCount })
    },
    [grouped]
  )
  const requestDiscardAllInArea = useCallback(
    (area: DiscardAllArea, confirmedPaths?: readonly string[]): void => {
      if (!worktreePath || !activeWorktreeId || isExecutingBulk) {
        return
      }
      const paths = confirmedPaths ?? getDiscardAllPaths(grouped[area], area)
      if (paths.length === 0) {
        return
      }
      askToDiscardPaths(area, paths)
    },
    [activeWorktreeId, askToDiscardPaths, grouped, isExecutingBulk, worktreePath]
  )
  const requestDiscardEntry = useCallback(
    (entry: GitStatusEntry): void => {
      if (!worktreePath || !activeWorktreeId || isExecutingBulk) {
        return
      }
      setPendingDiscard({ kind: 'entry', entry })
    },
    [activeWorktreeId, isExecutingBulk, worktreePath]
  )
  const requestDiscardPaths = useCallback(
    (area: DiscardAllArea, paths: readonly string[]): void => {
      // Match execution gates so the dialog cannot confirm an action that silently does nothing.
      if (!worktreePath || !activeWorktreeId || isExecutingBulk || paths.length === 0) {
        return
      }
      askToDiscardPaths(area, paths)
    },
    [activeWorktreeId, askToDiscardPaths, isExecutingBulk, worktreePath]
  )
  const cancelPendingDiscard = useCallback(() => setPendingDiscard(null), [])
  const confirmPendingDiscard = useCallback((): void => {
    const pending = pendingDiscard
    if (!pending) {
      return
    }
    setPendingDiscard(null)
    if (pending.kind === 'entry') {
      void handleDiscard(pending.entry)
      return
    }
    void handleRevertAllInArea(pending.area, pending.paths)
  }, [handleDiscard, handleRevertAllInArea, pendingDiscard])

  return {
    pendingDiscard,
    requestDiscardAllInArea,
    requestDiscardEntry,
    requestDiscardPaths,
    cancelPendingDiscard,
    confirmPendingDiscard
  }
}

function formatSamplePaths(paths: readonly string[]): string {
  const sample = paths.slice(0, 3).join(', ')
  const hiddenCount = paths.length - 3
  return hiddenCount > 0
    ? translate(
        'auto.components.right.sidebar.SourceControl.discardFailedSampleMore',
        '{{paths}}, +{{count}} more',
        {
          paths: sample,
          count: hiddenCount,
          defaultValue_one: '{{paths}}, +{{count}} more'
        }
      )
    : sample
}
