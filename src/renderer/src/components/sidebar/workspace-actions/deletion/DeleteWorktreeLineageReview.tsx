import { useId, useMemo, useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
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
  formatUncommittedShort,
  type WorktreeReviewRow,
  type WorktreeUpstreamCheckState
} from './DeleteWorktreeLineageRow'

function resolveRowUpstream(
  worktree: Worktree,
  identity: string,
  kept: boolean,
  isFolder: boolean,
  upstreamStatusByWorktreeIdentity: ReadonlyMap<string, GitUpstreamStatus | null>
): { unpushedCount: number; upstreamState: WorktreeUpstreamCheckState | undefined } {
  if (kept || isFolder || worktree.isMainWorktree) {
    return { unpushedCount: 0, upstreamState: undefined }
  }
  if (!upstreamStatusByWorktreeIdentity.has(identity)) {
    return { unpushedCount: 0, upstreamState: 'checking' }
  }
  const status = upstreamStatusByWorktreeIdentity.get(identity)
  if (!status) {
    return { unpushedCount: 0, upstreamState: 'unknown' }
  }
  if (status.ahead > 0) {
    return { unpushedCount: status.ahead, upstreamState: 'known' }
  }
  return status.hasUpstream
    ? { unpushedCount: 0, upstreamState: 'known' }
    : { unpushedCount: 0, upstreamState: 'unknown' }
}

export function DeleteWorktreeLineageReview({
  parent,
  descendants,
  directChildIdentities,
  repoMap,
  dirtyChanges,
  upstreamStatusByWorktreeIdentity,
  atRiskLocalFilesByIdentity,
  unsavedFiles,
  keepChildren
}: {
  parent: Worktree
  descendants: readonly Worktree[]
  directChildIdentities: ReadonlySet<string>
  repoMap: Map<string, Repo>
  dirtyChanges: ReturnType<typeof useDeleteWorktreeDirtyChanges>
  upstreamStatusByWorktreeIdentity: ReadonlyMap<string, GitUpstreamStatus | null>
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  unsavedFiles: readonly OpenFile[]
  keepChildren: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const projects = useAppStore((s) => s.projects)
  const projectHostSetups = useAppStore((s) => s.projectHostSetups)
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
    const { unpushedCount, upstreamState } = resolveRowUpstream(
      worktree,
      identity,
      kept,
      isFolder,
      upstreamStatusByWorktreeIdentity
    )
    return {
      worktree,
      identity,
      isParent,
      isDirectChild: directChildIdentities.has(identity),
      kept,
      projectLabel: group.key === parentGroup.key ? undefined : group.label,
      changeCount: dirtyChanges.counts.get(changeKey),
      checkState: dirtyChanges.checkStates.get(changeKey),
      preview: dirtyChanges.previews.get(changeKey),
      ignored: atRiskLocalFilesByIdentity.get(identity),
      unsaved: unsavedByWorkspace.get(worktree.id) ?? [],
      unpushedCount,
      upstreamState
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
  let hasUnknownUpstream = false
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
    if (row.upstreamState === 'unknown') {
      hasUnknownUpstream = true
    }
    if (
      row.checkState === 'checking' ||
      row.ignored?.status === 'checking' ||
      row.upstreamState === 'checking'
    ) {
      isChecking = true
    }
  }

  const uncommittedText = formatUncommittedShort(totalUncommitted, hasUncountedDirty, t)
  const hasEstablishedUncommitted = uncommittedText !== null
  const hasWarningState = totalUnpushed > 0 || totalUnsaved > 0 || hasUnavailableGitCheck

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

  const summaryParts: string[] = []
  if (uncommittedText) {
    summaryParts.push(uncommittedText)
  }
  summaryParts.push(workspaceCountLabel)
  if (totalUnsaved > 0) {
    summaryParts.push(
      t('worktree.delete.loss.unsavedShort', '{{count}} unsaved', { count: totalUnsaved })
    )
  }
  if (totalUnpushed > 0) {
    summaryParts.push(
      t('worktree.delete.loss.unpushedShort', '{{count}} unpushed', { count: totalUnpushed })
    )
  } else if (hasUnknownUpstream) {
    summaryParts.push(t('worktree.delete.upstreamUnknownShort', 'unpushed unknown'))
  }
  if (localOnlyCountLabel) {
    summaryParts.push(localOnlyCountLabel)
  } else if (localOnlyIncomplete) {
    summaryParts.push(
      t(
        'components.workspace.delete.localOnlyFiles.unchecked',
        'Local-only files could not be fully checked'
      )
    )
  } else if (localOnlyUnsupported) {
    summaryParts.push(
      t('components.workspace.delete.localOnlyFiles.unavailable', 'Local-only files not checked')
    )
  }
  if (hasUnavailableGitCheck) {
    summaryParts.push(
      t('components.workspace.delete.changes.unavailable', 'Changes could not be checked')
    )
  }
  if (isChecking) {
    summaryParts.push(t('components.workspace.delete.changes.checkingShort', 'Checking…'))
  }
  if (summaryParts.length === 1) {
    summaryParts.push(t('components.workspace.delete.changes.noneLower', 'no uncommitted changes'))
  }

  const summaryLabel = summaryParts.join(' · ')
  const borderClass = hasEstablishedUncommitted
    ? 'border-destructive/30'
    : hasWarningState
      ? 'border-status-warning-border'
      : 'border-border'
  const triggerToneClass = hasEstablishedUncommitted
    ? 'font-medium text-destructive'
    : hasWarningState
      ? 'font-medium text-status-warning-text'
      : 'text-muted-foreground hover:text-foreground'

  return (
    <div className={cn('min-w-0 border-y', borderClass)}>
      <span className="sr-only" aria-live="polite">
        {summaryLabel}
      </span>
      <button
        type="button"
        aria-expanded={listOpen}
        aria-controls={listOpen ? listId : undefined}
        onClick={() => {
          setUserOpenChoice(!listOpen)
        }}
        className={cn(
          'group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          triggerToneClass
        )}
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          {hasEstablishedUncommitted ? (
            <span className="size-1.5 rounded-full bg-destructive" />
          ) : hasWarningState ? (
            <span className="size-1.5 rounded-full bg-status-warning" />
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
