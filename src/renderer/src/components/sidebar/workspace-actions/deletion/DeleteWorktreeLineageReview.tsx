import { useId, useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { RemovalUnsavedFile } from './other-window-unsaved-files'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { useDeleteWorktreeDirtyChanges } from './use-delete-worktree-dirty-changes'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'
import { deleteWorktreeUnsavedLossText } from './DeleteWorktreeChangesFileList'
import {
  DeleteWorktreeLineageRow,
  StatusSegmentList,
  formatUncommittedShort,
  type WorktreeReviewRow,
  type WorktreeStatusSegment
} from './DeleteWorktreeLineageRow'

export function DeleteWorktreeLineageReview({
  parent,
  descendants,
  directChildIdentities,
  repoMap,
  dirtyChanges,
  atRiskLocalFilesByIdentity,
  unsavedFiles,
  keepChildren
}: {
  parent: Worktree
  descendants: readonly Worktree[]
  directChildIdentities: ReadonlySet<string>
  repoMap: ReadonlyMap<string, Repo>
  dirtyChanges: ReturnType<typeof useDeleteWorktreeDirtyChanges>
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  unsavedFiles: readonly RemovalUnsavedFile[]
  keepChildren: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const unsavedByWorkspace = Map.groupBy(unsavedFiles, (file) => file.worktreeId)

  const rows = [parent, ...descendants].map((worktree): WorktreeReviewRow => {
    const identity = getWorktreeHostIdentity(worktree)
    const changeKey = worktree.hostId ? identity : worktree.id
    const isParent = worktree === parent
    const kept = !isParent && (keepChildren || worktree.isMainWorktree)
    const isFolder = isFolderWorkspaceDelete(repoMap, worktree)
    return {
      worktree,
      identity,
      isParent,
      isDirectChild: directChildIdentities.has(identity),
      isFolder,
      kept,
      changeCount: dirtyChanges.counts.get(changeKey),
      checkState: dirtyChanges.checkStates.get(changeKey),
      preview: dirtyChanges.previews.get(changeKey),
      ignored: atRiskLocalFilesByIdentity.get(identity),
      unsaved: unsavedByWorkspace.get(worktree.id) ?? []
    }
  })

  const activeRows = rows.filter((row) => !row.kept)
  let totalUncommitted = 0
  let hasUncountedDirty = false
  let gitCoverageIncomplete = false
  let totalUnsaved = 0
  let totalLocalOnly = 0
  let localOnlyIncomplete = false
  let notCheckedCount = 0
  let isChecking = false

  for (const row of activeRows) {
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
  const hasEstablishedUncommitted = uncommittedText !== null

  // Latch auto-open on established uncommitted risk so async status updates never collapse focus.
  const [autoOpened, setAutoOpened] = useState(hasEstablishedUncommitted)
  if (hasEstablishedUncommitted && !autoOpened) {
    setAutoOpened(true)
  }
  const [userOpenChoice, setUserOpenChoice] = useState<boolean | null>(null)
  const listOpen = userOpenChoice ?? autoOpened
  const [expandedByIdentity, setExpandedByIdentity] = useState<Record<string, boolean>>({})

  const workspaceCountLabel = t('worktree.delete.workspaceCount', '{{count}} workspaces', {
    count: activeRows.length,
    defaultValue_one: '{{count}} workspace'
  })

  // Lead with neutral scope, then per-segment risk colors (red uncommitted, amber unsaved/not checked, muted rest).
  const summarySegments: WorktreeStatusSegment[] = [{ text: workspaceCountLabel, tone: 'muted' }]
  if (uncommittedText) {
    summarySegments.push({ text: uncommittedText, tone: 'danger' })
  }
  const unsavedLossText = deleteWorktreeUnsavedLossText(totalUnsaved, t)
  if (unsavedLossText) {
    summarySegments.push({ text: unsavedLossText, tone: 'warning' })
  }
  if (notCheckedCount > 0) {
    summarySegments.push({
      text: t('worktree.delete.notCheckedCount', '{{count}} not checked', {
        count: notCheckedCount
      }),
      tone: 'warning'
    })
  }
  if (totalLocalOnly > 0) {
    summarySegments.push({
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
    summarySegments.push({
      text: t('components.workspace.delete.changes.checkingShort', 'Checking…'),
      tone: 'muted'
    })
  }
  const hasAnyGitWorkspace = activeRows.some((row) => !row.isFolder)
  if (summarySegments.length === 1 && hasAnyGitWorkspace) {
    summarySegments.push({
      text: t('components.workspace.delete.changes.noneLower', 'no uncommitted changes'),
      tone: 'muted'
    })
  }

  const summaryAnnouncement = summarySegments.map((s) => s.text).join(' · ')

  return (
    <div className="min-w-0 border-y border-border">
      <span className="sr-only" aria-live="polite">
        {summaryAnnouncement}
      </span>
      <button
        type="button"
        aria-expanded={listOpen}
        aria-controls={listId}
        onClick={() => {
          setUserOpenChoice(!listOpen)
        }}
        className="group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 py-2 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          <Folder className="size-4 text-muted-foreground" />
        </span>
        <StatusSegmentList segments={summarySegments} wrap className="flex-1 text-left" />
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none',
            listOpen && 'rotate-90 text-foreground'
          )}
        />
      </button>

      <div id={listId} hidden={!listOpen}>
        {listOpen ? (
          <ul
            aria-label={t('worktree.delete.workspacesToReview', 'Workspaces to review')}
            className="scrollbar-sleek max-h-56 divide-y divide-border/60 overflow-y-auto border-t border-border/60"
          >
            {rows.map((row) => (
              <DeleteWorktreeLineageRow
                key={row.identity}
                row={row}
                isExpanded={!!expandedByIdentity[row.identity]}
                keepChildren={keepChildren}
                onToggle={() =>
                  setExpandedByIdentity((prev) => ({
                    ...prev,
                    [row.identity]: !prev[row.identity]
                  }))
                }
              />
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}
