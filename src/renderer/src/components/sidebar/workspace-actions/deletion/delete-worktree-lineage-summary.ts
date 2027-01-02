// @protected-copy
import type { Translate } from '@/i18n/use-translate'
import { deleteWorktreeUnsavedLossText } from './DeleteWorktreeChangesFileList'
import {
  formatUncommittedShort,
  type WorktreeReviewRow,
  type WorktreeStatusSegment
} from './DeleteWorktreeLineageRow'

/** What deleting all these workspaces together loses, and how far the checks have got. */
export function summarizeLineageLoss(
  rows: readonly WorktreeReviewRow[],
  t: Translate
): { hasUncommitted: boolean; segments: WorktreeStatusSegment[] } {
  let totalUncommitted = 0
  let hasUncountedDirty = false
  let gitCoverageIncomplete = false
  let totalUnsaved = 0
  let totalLocalOnly = 0
  let localOnlyIncomplete = false
  let notCheckedCount = 0
  let isChecking = false

  for (const row of rows) {
    totalUnsaved += row.unsaved.length
    if (row.isFolder) {
      continue
    }
    if (row.changeCount !== undefined) {
      if (row.changeCount > 0) {
        totalUncommitted += row.changeCount
      } else {
        hasUncountedDirty = true
      }
    }
    const gitUnavailable = row.checkState === 'unavailable'
    const gitPending = row.checkState === 'checking'
    if (gitUnavailable || gitPending) {
      gitCoverageIncomplete = true
    }
    const localFiles = row.ignored?.status === 'complete' ? row.ignored.files : undefined
    if (localFiles) {
      totalLocalOnly += localFiles.count
    }
    const localOnlyUnavailable =
      row.ignored?.status === 'unsupported' || (localFiles !== undefined && !localFiles.complete)
    const localOnlyPending = row.ignored?.status === 'checking'
    if (localOnlyUnavailable || localOnlyPending) {
      localOnlyIncomplete = true
    }
    if (gitUnavailable || localOnlyUnavailable) {
      notCheckedCount += 1
    }
    if (gitPending || localOnlyPending) {
      isChecking = true
    }
  }

  const uncommittedText = formatUncommittedShort(
    totalUncommitted,
    hasUncountedDirty || (totalUncommitted > 0 && gitCoverageIncomplete),
    t
  )

  const workspaceCountLabel = t('worktree.delete.workspaceCount', '{{count}} workspaces', {
    count: rows.length,
    defaultValue_one: '{{count}} workspace'
  })

  // Lead with neutral scope, then per-segment risk colors (red uncommitted, amber unsaved/not checked, muted rest).
  const segments: WorktreeStatusSegment[] = [{ text: workspaceCountLabel, tone: 'muted' }]
  if (uncommittedText) {
    segments.push({ text: uncommittedText, tone: 'danger' })
  }
  const unsavedLossText = deleteWorktreeUnsavedLossText(totalUnsaved, t)
  if (unsavedLossText) {
    segments.push({ text: unsavedLossText, tone: 'warning' })
  }
  if (notCheckedCount > 0) {
    segments.push({
      text: t('worktree.delete.notCheckedCount', '{{count}} not checked', {
        count: notCheckedCount
      }),
      tone: 'warning'
    })
  }
  if (totalLocalOnly > 0) {
    segments.push({
      text: localOnlyIncomplete
        ? t('components.workspace.delete.localOnlyFiles.shortPlus', '{{count}}+ local-only', {
            count: totalLocalOnly
          })
        : t('components.workspace.delete.localOnlyFiles.short', '{{count}} local-only', {
            count: totalLocalOnly
          }),
      tone: 'muted'
    })
  }
  if (isChecking) {
    segments.push({
      text: t('components.workspace.delete.changes.checkingShort', 'Checking…'),
      tone: 'muted'
    })
  }
  const hasAnyGitWorkspace = rows.some((row) => !row.isFolder)
  if (segments.length === 1 && hasAnyGitWorkspace) {
    segments.push({
      text: t('components.workspace.delete.changes.noneLower', 'no uncommitted changes'),
      tone: 'muted'
    })
  }
  return { hasUncommitted: uncommittedText !== null, segments }
}
