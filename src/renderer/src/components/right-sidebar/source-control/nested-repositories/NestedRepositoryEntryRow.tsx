import { useCallback } from 'react'
import { ChevronDown, Minus, Plus, Trash, Undo2 } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { basename, dirname, joinPath } from '@/lib/path'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepositoryIndexAction } from '../../../../../../shared/git/status/nested-repository-status-types'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import {
  canDiscardStatusEntry,
  getConflictResolutions,
  type ConflictResolution
} from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import {
  getUnstageAllPaths,
  isStageableStatusEntry,
  isSubmoduleWorktreeOnlyChange
} from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { ActionButton } from '../listing/action-button'
import { ConflictBadge } from '../listing/conflict-badge'
import {
  CONFLICT_RESOLUTION_ICONS,
  getLocalizedConflictResolutionLabel
} from '../listing/conflict-label'
import { DiffLineCounts } from '../listing/diff-line-counts'
import { SourceControlEntryContextMenu } from '../listing/entry-context-menu'
import {
  getSubmoduleWorktreeOnlyLabel,
  getSubmoduleWorktreeOnlyTooltip,
  SOURCE_CONTROL_ROW_ACTION_OVERLAY_CLASS
} from '../listing/row-layout'
import type { NestedRepository } from './use-nested-repositories'

/** One changed file of a nested repository: open its diff, resolve, stage, or discard it in place. */
export function NestedRepositoryEntryRow({
  worktreeId,
  repository,
  entry,
  selected,
  onSelect,
  onOpen,
  onIndex,
  onDiscard,
  onResolveConflict,
  onContextMenu,
  readOnly = false,
  submoduleExpansion,
  depth
}: {
  worktreeId: string
  repository: NestedRepository
  entry: GitStatusEntry
  selected: boolean
  onSelect: (event: React.MouseEvent, repository: NestedRepository, entry: GitStatusEntry) => void
  onOpen: (repository: NestedRepository, entry: GitStatusEntry) => void
  onIndex: (
    repositoryPath: string,
    filePaths: readonly string[],
    action: NestedRepositoryIndexAction
  ) => void
  onDiscard: (repository: NestedRepository, entry: GitStatusEntry) => void
  onResolveConflict: (
    repository: NestedRepository,
    entry: GitStatusEntry,
    resolution: ConflictResolution
  ) => void
  onContextMenu: (repository: NestedRepository, entry: GitStatusEntry) => void
  /** Submodule-internal rows are read-only: the parent repository cannot mutate their working tree. */
  readOnly?: boolean
  /** A dirty gitlink: clicking toggles its inner changes instead of opening an uninformative diff. */
  submoduleExpansion?: { isExpanded: boolean; onToggle: () => void }
  /** Tree-view nesting depth; omitted for the flat list's fixed indent. */
  depth?: number
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const parentDir = dirname(entry.path)
  const directory = parentDir === '.' ? '' : parentDir
  const isStaged = entry.area === 'staged'
  const canDiscard = !readOnly && canDiscardStatusEntry(entry)
  const canStage = !readOnly && isStageableStatusEntry(entry)
  const conflictResolutions = readOnly ? [] : getConflictResolutions(entry)
  const isSubmoduleWorktreeOnly = isSubmoduleWorktreeOnlyChange(entry)
  const absolutePath = joinPath(repository.path, entry.path)
  const relativePath = `${repository.relativePath}/${entry.path}`
  const revealInExplorer = useCallback((id: string, path: string) => {
    useAppStore.getState().revealInExplorer(id, path)
  }, [])

  return (
    <SourceControlEntryContextMenu
      currentWorktreeId={worktreeId}
      absolutePath={absolutePath}
      relativePath={relativePath}
      hasWorkingTreeFile={entry.status !== 'deleted'}
      connectionId={null}
      onView={() => onOpen(repository, entry)}
      conflictResolutions={conflictResolutions}
      onResolveConflict={(resolution) => onResolveConflict(repository, entry, resolution)}
      onRevealInExplorer={revealInExplorer}
      onOpenChange={(open) => {
        if (open) {
          onContextMenu(repository, entry)
        }
      }}
    >
      <li className="group relative">
        <button
          type="button"
          className={cn(
            'flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pr-2 text-left hover:bg-accent group-hover:pr-20',
            depth === undefined ? 'pl-7' : undefined,
            selected && 'bg-accent/60'
          )}
          style={depth === undefined ? undefined : { paddingLeft: `${depth * 12 + 20}px` }}
          title={relativePath}
          onClick={(event) => {
            if (submoduleExpansion) {
              // Ignore the second click of a double-click or expansion immediately collapses again.
              if (event.detail > 1) {
                return
              }
              submoduleExpansion.onToggle()
              return
            }
            onSelect(event, repository, entry)
          }}
          onDoubleClick={() => {
            if (!submoduleExpansion) {
              onOpen(repository, entry)
            }
          }}
        >
          {submoduleExpansion && (
            <ChevronDown
              className={cn(
                'size-3 shrink-0 text-muted-foreground transition-transform',
                !submoduleExpansion.isExpanded && '-rotate-90'
              )}
            />
          )}
          <FileTypeIcon
            filePath={entry.path}
            className="size-3.5 shrink-0"
            style={{ color: STATUS_COLORS[entry.status] }}
          />
          <span className="max-w-[60%] truncate text-xs text-foreground">
            {basename(entry.path)}
          </span>
          {directory && (
            <span className="truncate text-2xs text-muted-foreground">{directory}</span>
          )}
          {isStaged && (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {t('auto.components.right.sidebar.SourceControl.nestedRepositoryStaged', 'Staged')}
            </span>
          )}
          {isSubmoduleWorktreeOnly && (
            <span
              className="truncate text-2xs text-muted-foreground"
              title={getSubmoduleWorktreeOnlyTooltip(t)}
            >
              {getSubmoduleWorktreeOnlyLabel(t)}
            </span>
          )}
          {entry.conflictStatus ? (
            <ConflictBadge entry={entry} />
          ) : (
            <>
              <DiffLineCounts added={entry.added} removed={entry.removed} />
              <span
                className="ml-auto w-4 shrink-0 text-center text-2xs font-bold"
                style={{ color: STATUS_COLORS[entry.status] }}
              >
                {STATUS_LABELS[entry.status]}
              </span>
            </>
          )}
        </button>
        <div className={cn(SOURCE_CONTROL_ROW_ACTION_OVERLAY_CLASS, readOnly && 'hidden')}>
          {conflictResolutions.map((resolution) => (
            <ActionButton
              key={resolution}
              icon={CONFLICT_RESOLUTION_ICONS[resolution]}
              title={getLocalizedConflictResolutionLabel(resolution, t)}
              onClick={() => onResolveConflict(repository, entry, resolution)}
            />
          ))}
          {canDiscard && (
            <ActionButton
              icon={entry.area === 'untracked' ? Trash : Undo2}
              title={
                entry.area === 'untracked'
                  ? t(
                      'auto.components.right.sidebar.SourceControl.11463f7a98',
                      'Delete untracked file'
                    )
                  : entry.status === 'deleted'
                    ? t('auto.components.right.sidebar.SourceControl.989f3d5e34', 'Restore file')
                    : t('auto.components.right.sidebar.SourceControl.d54dd48b0b', 'Discard changes')
              }
              onClick={() => onDiscard(repository, entry)}
            />
          )}
          {isStaged ? (
            <ActionButton
              icon={Minus}
              title={t(
                'auto.components.right.sidebar.SourceControl.nestedRepositoryUnstage',
                'Unstage'
              )}
              onClick={() => onIndex(repository.path, getUnstageAllPaths([entry]), 'unstage')}
            />
          ) : (
            canStage && (
              <ActionButton
                icon={Plus}
                title={t(
                  'auto.components.right.sidebar.SourceControl.nestedRepositoryStage',
                  'Stage'
                )}
                onClick={() => onIndex(repository.path, [entry.path], 'stage')}
              />
            )
          )}
        </div>
      </li>
    </SourceControlEntryContextMenu>
  )
}
