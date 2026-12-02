import { useId, useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { useDeleteWorktreeDirtyChanges } from './use-delete-worktree-dirty-changes'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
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
  dirtyChanges,
  atRiskLocalFilesByIdentity,
  unsavedFiles,
  keepChildren
}: {
  parent: Worktree
  descendants: readonly Worktree[]
  directChildIdentities: ReadonlySet<string>
  dirtyChanges: ReturnType<typeof useDeleteWorktreeDirtyChanges>
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  unsavedFiles: readonly OpenFile[]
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
    return {
      worktree,
      identity,
      isParent,
      isDirectChild: directChildIdentities.has(identity),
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
  let totalUnsaved = 0
  let totalLocalOnly = 0
  let localOnlyIncomplete = false
  let notCheckedCount = 0
  let isChecking = false

  for (const row of activeRows) {
    if (row.changeCount !== undefined) {
      if (row.changeCount > 0) {
        totalUncommitted += row.changeCount
      } else {
        hasUncountedDirty = true
      }
    }
    totalUnsaved += row.unsaved.length
    const localFiles = row.ignored?.status === 'complete' ? row.ignored.files : undefined
    if (localFiles) {
      totalLocalOnly += localFiles.count
      if (!localFiles.complete) {
        localOnlyIncomplete = true
      }
    }
    const rowNotChecked =
      row.checkState === 'unavailable' ||
      row.ignored?.status === 'unsupported' ||
      (localFiles !== undefined && !localFiles.complete)
    if (rowNotChecked) {
      notCheckedCount += 1
    }
    if (row.checkState === 'checking' || row.ignored?.status === 'checking') {
      isChecking = true
    }
  }

  const uncommittedText = formatUncommittedShort(totalUncommitted, hasUncountedDirty, t)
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
  if (totalUnsaved > 0) {
    summarySegments.push({
      text: t('worktree.delete.loss.unsavedShort', '{{count}} unsaved', { count: totalUnsaved }),
      tone: 'warning'
    })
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
  if (summarySegments.length === 1) {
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
