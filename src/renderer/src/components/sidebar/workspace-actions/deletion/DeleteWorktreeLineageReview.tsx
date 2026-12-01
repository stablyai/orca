import { useId, useMemo, useState } from 'react'
import { ChevronRight, Folder, Workflow } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { DeleteWorktreeChangesFileList } from './DeleteWorktreeChangesSummary'
import { DeleteWorktreeLocalFilesList } from './DeleteWorktreeLocalFilesHint'
import type {
  DeleteWorktreeChangeCheckState,
  DeleteWorktreeDirtyChangePreview
} from './delete-worktree-dirty-change-counts'
import type { useDeleteWorktreeDirtyChanges } from './use-delete-worktree-dirty-changes'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'

type WorktreeReviewRow = {
  worktree: Worktree
  identity: string
  isParent: boolean
  kept: boolean
  projectLabel: string | undefined
  changeCount: number | undefined
  checkState: DeleteWorktreeChangeCheckState | undefined
  preview: DeleteWorktreeDirtyChangePreview | undefined
  ignored: DeleteWorktreeLocalFilesState | undefined
  unsaved: readonly OpenFile[]
  unpushedCount: number
}

function formatRealLossParts(
  {
    changeCount,
    hasUncountedDirty,
    unsavedCount,
    unpushedCount
  }: {
    changeCount: number
    hasUncountedDirty: boolean
    unsavedCount: number
    unpushedCount: number
  },
  t: Translate
): string | null {
  const parts: string[] = []
  if (changeCount > 0) {
    parts.push(
      t('worktree.delete.loss.uncommittedShort', '{{count}} uncommitted', { count: changeCount })
    )
  } else if (hasUncountedDirty) {
    parts.push(t('worktree.delete.loss.uncountedShort', 'Uncommitted'))
  }
  if (unsavedCount > 0) {
    parts.push(t('worktree.delete.loss.unsavedShort', '{{count}} unsaved', { count: unsavedCount }))
  }
  if (unpushedCount > 0) {
    parts.push(
      t('worktree.delete.loss.unpushedShort', '{{count}} unpushed', { count: unpushedCount })
    )
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

function rowHasRealLoss(row: WorktreeReviewRow): boolean {
  return (
    !row.kept && (row.changeCount !== undefined || row.unsaved.length > 0 || row.unpushedCount > 0)
  )
}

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
    const ahead = !kept && !isFolder ? (remoteStatusesByWorktree[worktree.id]?.ahead ?? 0) : 0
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

  const summaryLabel = hasRealLoss
    ? realLossSummary
    : totalLocalOnly > 0
      ? `${workspaceCountLabel} · ${
          localOnlyIncomplete
            ? t(
                'components.workspace.delete.localOnlyFiles.countPlus',
                '{{count}}+ local-only files',
                {
                  count: totalLocalOnly
                }
              )
            : t('components.workspace.delete.localOnlyFiles.count', '{{count}} local-only files', {
                count: totalLocalOnly,
                defaultValue_one: '{{count}} local-only file'
              })
        }`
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
          {rows.map((row) => {
            const Icon = row.isParent ? Folder : Workflow
            const isExpanded = !!expandedByIdentity[row.identity]
            const rowRealLoss = row.kept
              ? null
              : formatRealLossParts(
                  {
                    changeCount: row.changeCount ?? 0,
                    hasUncountedDirty: row.changeCount === 0,
                    unsavedCount: row.unsaved.length,
                    unpushedCount: row.unpushedCount
                  },
                  t
                )
            const localOnlyFiles =
              row.ignored?.status === 'complete' ? row.ignored.files : undefined
            const localOnlyCount = localOnlyFiles?.count ?? 0
            const rowStatus = row.kept
              ? t('worktree.delete.keptShort', 'Kept')
              : rowRealLoss
                ? rowRealLoss
                : localOnlyCount > 0
                  ? localOnlyFiles?.complete === false
                    ? t(
                        'components.workspace.delete.localOnlyFiles.shortPlus',
                        '{{count}}+ local-only',
                        {
                          count: localOnlyCount
                        }
                      )
                    : t(
                        'components.workspace.delete.localOnlyFiles.short',
                        '{{count}} local-only',
                        {
                          count: localOnlyCount
                        }
                      )
                  : row.checkState === 'checking' || row.ignored?.status === 'checking'
                    ? t('components.workspace.delete.changes.checkingShort', 'Checking…')
                    : null
            const isRiskyRow = rowHasRealLoss(row)
            const hasFileList =
              (row.preview?.files.length ?? 0) > 0 ||
              row.unsaved.length > 0 ||
              row.unpushedCount > 0 ||
              localOnlyCount > 0

            return (
              <li key={row.identity} className="min-w-0">
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() =>
                    setExpandedByIdentity((prev) => ({
                      ...prev,
                      [row.identity]: !prev[row.identity]
                    }))
                  }
                  className={cn(
                    'group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[13px] outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                    row.kept && 'opacity-55'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-4 shrink-0 items-center justify-center"
                  >
                    <Icon className="size-4 text-muted-foreground" />
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate font-medium text-foreground"
                    title={row.worktree.displayName}
                  >
                    {row.worktree.displayName}
                  </span>
                  {rowStatus ? (
                    <span
                      className={cn(
                        'shrink-0 whitespace-nowrap text-xs',
                        isRiskyRow ? 'font-medium text-destructive' : 'text-muted-foreground'
                      )}
                      title={rowStatus}
                    >
                      {rowStatus}
                    </span>
                  ) : null}
                  <ChevronRight
                    aria-hidden="true"
                    className={cn(
                      'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none',
                      isExpanded && 'rotate-90 text-foreground'
                    )}
                  />
                </button>

                {isExpanded ? (
                  <div className="min-w-0 space-y-1.5 pb-2.5 pl-6 pt-0.5 text-xs">
                    <div
                      className="truncate font-mono text-[11px] text-muted-foreground"
                      title={row.worktree.path}
                    >
                      {row.worktree.path}
                    </div>
                    {row.kept ? (
                      <p className="text-muted-foreground">
                        {keepChildren
                          ? t(
                              'worktree.delete.childrenPreservedShort',
                              'Will become a top-level workspace.'
                            )
                          : t(
                              'auto.components.sidebar.DeleteWorktreeDialog.gitBlocksMainWorktree',
                              'Git does not allow removing the main worktree.'
                            )}
                      </p>
                    ) : (
                      <>
                        {row.unpushedCount > 0 ? (
                          <p className="font-mono text-xs text-destructive">
                            ↑{' '}
                            {t(
                              'worktree.delete.unpushedCommitsLine',
                              '{{count}} unpushed commits',
                              {
                                count: row.unpushedCount,
                                defaultValue_one: '{{count}} unpushed commit'
                              }
                            )}
                          </p>
                        ) : null}
                        {(row.preview?.files.length ?? 0) > 0 || row.unsaved.length > 0 ? (
                          <DeleteWorktreeChangesFileList
                            preview={row.preview}
                            unsavedFiles={row.unsaved}
                          />
                        ) : null}
                        {localOnlyFiles && localOnlyFiles.count > 0 ? (
                          <DeleteWorktreeLocalFilesList files={localOnlyFiles} />
                        ) : null}
                        {!hasFileList ? (
                          <p className="text-muted-foreground">
                            {row.checkState === 'checking'
                              ? t(
                                  'components.workspace.delete.changes.checking',
                                  'Checking for changes…'
                                )
                              : row.checkState === 'unavailable'
                                ? t(
                                    'components.workspace.delete.changes.unavailable',
                                    'Changes could not be checked'
                                  )
                                : t(
                                    'components.workspace.delete.changes.none',
                                    'No uncommitted changes'
                                  )}
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
