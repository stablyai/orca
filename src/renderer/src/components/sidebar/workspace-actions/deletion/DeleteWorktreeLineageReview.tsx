import { useId, useMemo, useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { useDeleteWorktreeDirtyChanges } from './use-delete-worktree-dirty-changes'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'
import {
  DeleteWorktreeLineageRow,
  formatRealLossParts,
  type WorktreeReviewRow
} from './DeleteWorktreeLineageRow'

export function DeleteWorktreeLineageReview({
  parent,
  descendants,
  repoMap,
  dirtyChanges,
  atRiskLocalFilesByIdentity,
  unsavedFiles,
  keepChildren
}: {
  parent: Worktree
  descendants: readonly Worktree[]
  repoMap: Map<string, Repo>
  dirtyChanges: ReturnType<typeof useDeleteWorktreeDirtyChanges>
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  unsavedFiles: readonly OpenFile[]
  keepChildren: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const projects = useAppStore((s) => s.projects)
  const projectHostSetups = useAppStore((s) => s.projectHostSetups)
  const remoteStatusesByWorktree = useAppStore((s) => s.remoteStatusesByWorktree)
  const projectIndex = useMemo(
    () => buildProjectGroupingIndex({ projects, projectHostSetups }),
    [projects, projectHostSetups]
  )
  const parentGroup = getProjectGroupingForRepo(parent.repoId, repoMap, projectIndex)
  const unsavedByWorkspace = Map.groupBy(unsavedFiles, (file) => file.worktreeId)

  const rows = [parent, ...descendants].map((worktree): WorktreeReviewRow => {
    const identity = getWorktreeHostIdentity(worktree)
    const changeKey = worktree.hostId ? identity : worktree.id
    const isParent = worktree === parent
    const kept = !isParent && (keepChildren || worktree.isMainWorktree)
    const isFolder = isFolderWorkspaceDelete(repoMap, worktree)
    const group = getProjectGroupingForRepo(worktree.repoId, repoMap, projectIndex)
    // remoteStatusesByWorktree is keyed by bare worktree.id (not host-qualified), so only trust it for local worktrees.
    const ahead =
      !kept && !isFolder && !worktree.hostId
        ? (remoteStatusesByWorktree[worktree.id]?.ahead ?? 0)
        : 0
    return {
      worktree,
      identity,
      isParent,
      kept,
      projectLabel: group.key === parentGroup.key ? undefined : group.label,
      changeCount: dirtyChanges.counts.get(changeKey),
      checkState: dirtyChanges.checkStates.get(changeKey),
      preview: dirtyChanges.previews.get(changeKey),
      ignored: atRiskLocalFilesByIdentity.get(identity),
      unsaved: unsavedByWorkspace.get(worktree.id) ?? [],
      unpushedCount: Math.max(ahead, 0)
    }
  })

  const activeRows = rows.filter((row) => !row.kept)
  let totalUncommitted = 0
  let hasUncountedDirty = false
  let totalUnsaved = 0
  let totalUnpushed = 0
  let totalLocalOnly = 0
  let localOnlyIncomplete = false
  let localOnlyUnsupported = false
  let hasUnavailableGitCheck = false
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
    totalUnpushed += row.unpushedCount
    if (row.ignored?.status === 'complete') {
      totalLocalOnly += row.ignored.files.count
      if (!row.ignored.files.complete) {
        localOnlyIncomplete = true
      }
    } else if (row.ignored?.status === 'unsupported') {
      localOnlyUnsupported = true
    }
    if (row.checkState === 'unavailable') {
      hasUnavailableGitCheck = true
    }
    if (row.checkState === 'checking' || row.ignored?.status === 'checking') {
      isChecking = true
    }
  }

  const realLossSummary = formatRealLossParts(
    {
      changeCount: totalUncommitted,
      hasUncountedDirty,
      unsavedCount: totalUnsaved,
      unpushedCount: totalUnpushed
    },
    t
  )
  const hasRealLoss = realLossSummary !== null

  const [userOpenChoice, setUserOpenChoice] = useState<boolean | null>(null)
  const listOpen = userOpenChoice ?? hasRealLoss
  const [expandedByIdentity, setExpandedByIdentity] = useState<Record<string, boolean>>({})

  const workspaceCountLabel = t('worktree.delete.workspaceCount', '{{count}} workspaces', {
    count: activeRows.length,
    defaultValue_one: '{{count}} workspace'
  })

  const localOnlyCountLabel =
    totalLocalOnly > 0
      ? localOnlyIncomplete
        ? t('components.workspace.delete.localOnlyFiles.countPlus', '{{count}}+ local-only files', {
            count: totalLocalOnly
          })
        : t('components.workspace.delete.localOnlyFiles.count', '{{count}} local-only files', {
            count: totalLocalOnly,
            defaultValue_one: '{{count}} local-only file'
          })
      : null

  const unavailableLabel = t(
    'components.workspace.delete.changes.unavailable',
    'Changes could not be checked'
  )

  const summaryLabel = hasRealLoss
    ? realLossSummary
    : hasUnavailableGitCheck
      ? localOnlyCountLabel
        ? `${unavailableLabel} · ${localOnlyCountLabel}`
        : `${workspaceCountLabel} · ${unavailableLabel}`
      : localOnlyCountLabel
        ? `${workspaceCountLabel} · ${localOnlyCountLabel}`
        : localOnlyIncomplete
          ? `${workspaceCountLabel} · ${t('components.workspace.delete.localOnlyFiles.unchecked', 'Local-only files could not be fully checked')}`
          : localOnlyUnsupported
            ? `${workspaceCountLabel} · ${t('components.workspace.delete.localOnlyFiles.unavailable', 'Local-only files not checked')}`
            : isChecking
              ? `${workspaceCountLabel} · ${t('components.workspace.delete.changes.checking', 'Checking for changes…')}`
              : `${workspaceCountLabel} · ${t('components.workspace.delete.changes.noneLower', 'no uncommitted changes')}`

  return (
    <div
      className={cn('min-w-0 border-y', hasRealLoss ? 'border-destructive/30' : 'border-border')}
    >
      <button
        type="button"
        aria-expanded={listOpen}
        aria-controls={listId}
        onClick={() => {
          setUserOpenChoice(!listOpen)
        }}
        className={cn(
          'group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          hasRealLoss
            ? 'font-medium text-destructive'
            : 'text-muted-foreground hover:text-foreground'
        )}
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          {hasRealLoss ? (
            <span className="size-1.5 rounded-full bg-destructive" />
          ) : (
            <Folder className="size-4 text-muted-foreground" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate" title={summaryLabel}>
          {summaryLabel}
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none',
            listOpen && 'rotate-90 text-foreground'
          )}
        />
      </button>

      {listOpen ? (
        <ul
          id={listId}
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
  )
}
