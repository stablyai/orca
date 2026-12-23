import { createElement, memo } from 'react'
import { ChevronDown } from 'lucide-react'
import { STATUS_COLORS } from '@/lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import type { SourceControlTreeNode } from '../../../../../../shared/source-control/listing/source-control-tree'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { basename, dirname, joinGitFilePath } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { writeWorkspaceFileDragPaths } from '@/lib/files/drop/workspace-file-drag'
import { writeWorkspaceFileDragSourceForWorkspace } from '@/lib/files/drop/workspace-file-drag-source'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type {
  GitFileStatus,
  GitStagingArea,
  GitStatusEntry
} from '../../../../../../shared/git/status/git-status-types'
import {
  getCombinedDiffFileTreeSectionKey,
  type CombinedDiffBranchTreeArea,
  type CombinedDiffFileTreeEntry,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'

export type CombinedDiffTreeNode = SourceControlTreeNode<
  GitStatusEntry | GitBranchChangeEntry,
  GitStagingArea | CombinedDiffBranchTreeArea
>

// Estimate the 16px line plus 8px padding accurately so measurement cannot jump the scrollbar on first paint.
export const COMBINED_DIFF_TREE_ROW_HEIGHT_PX = 24
const COMBINED_DIFF_TREE_INDENT_PX = 12
const COMBINED_DIFF_TREE_DIRECTORY_PADDING_PX = 8
const COMBINED_DIFF_TREE_FILE_PADDING_PX = 20
const COMBINED_DIFF_TREE_CHEVRON_PX = 16

/** Sits over the row's button instead of inside it, so a tick never folds the folder or opens the file. */
function ViewedCheckbox({
  node,
  leftPx,
  viewed,
  pending,
  onMarkViewed
}: {
  node: CombinedDiffTreeNode
  leftPx: number
  viewed: boolean | 'indeterminate'
  pending: boolean
  onMarkViewed: (node: CombinedDiffTreeNode, viewed: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { path } = node
  let label: string
  if (node.type === 'directory') {
    label =
      viewed === true
        ? t('github.viewed.unmarkFolder', 'Unmark files in {{path}} as viewed', { path })
        : t('github.viewed.markFolder', 'Mark files in {{path}} as viewed', { path })
  } else {
    label =
      viewed === true
        ? t('github.viewed.unmarkFile', 'Unmark {{path}} as viewed', { path })
        : t('github.viewed.markFile', 'Mark {{path}} as viewed', { path })
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why a wrapper: the trigger's own data-state would replace the checkbox's checked state. */}
        <label
          className={cn(
            'absolute inset-y-0 -ml-1 flex w-5 cursor-pointer items-center justify-center',
            pending && 'opacity-60 transition-opacity delay-200'
          )}
          style={{ left: `${leftPx}px` }}
        >
          <Checkbox
            size="sm"
            checked={viewed}
            aria-label={label}
            aria-busy={pending}
            onCheckedChange={(next) => onMarkViewed(node, next === true)}
          />
        </label>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {viewed === true
          ? t('auto.components.GitHubItemDialog.ba8e329d92', 'Unmark viewed')
          : t('auto.components.GitHubItemDialog.16c1abe76c', 'Mark viewed')}
      </TooltipContent>
    </Tooltip>
  )
}

export const CombinedDiffFileTreeRow = memo(function CombinedDiffFileTreeRow({
  node,
  mode,
  worktreePath,
  sourceWorkspaceId,
  activeSectionKey,
  sectionIndexByKey,
  isCollapsed,
  visibleFileCount,
  viewed,
  viewedPending = false,
  onToggleDirectory,
  onMarkViewed,
  onNavigate
}: {
  node: CombinedDiffTreeNode
  mode: CombinedDiffFileTreeMode
  worktreePath: string
  sourceWorkspaceId?: string
  activeSectionKey: string | null
  sectionIndexByKey: ReadonlyMap<string, number>
  isCollapsed: boolean
  visibleFileCount?: number
  /** Undefined where the tree has no Viewed checkboxes. */
  viewed?: boolean | 'indeterminate'
  viewedPending?: boolean
  onToggleDirectory: (key: string) => void
  onMarkViewed: (node: CombinedDiffTreeNode, viewed: boolean) => void
  onNavigate: (entry: CombinedDiffFileTreeEntry) => void
}): React.JSX.Element {
  const isDirectory = node.type === 'directory'
  const indentPx =
    node.depth * COMBINED_DIFF_TREE_INDENT_PX +
    (isDirectory ? COMBINED_DIFF_TREE_DIRECTORY_PADDING_PX : COMBINED_DIFF_TREE_FILE_PADDING_PX)
  const viewedCheckbox =
    viewed === undefined ? null : (
      <ViewedCheckbox
        node={node}
        leftPx={isDirectory ? indentPx + COMBINED_DIFF_TREE_CHEVRON_PX : indentPx}
        viewed={viewed}
        pending={viewedPending}
        onMarkViewed={onMarkViewed}
      />
    )
  const viewedCheckboxSlot = viewedCheckbox && <span className="size-3 shrink-0" />
  if (node.type === 'directory') {
    return (
      <div
        data-list-fold-key={node.key}
        className="group relative flex w-full items-center gap-1 py-1 pr-3 text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        style={{ paddingLeft: `${indentPx}px` }}
        draggable
        onDragStart={(event) => {
          writeWorkspaceFileDragPaths(event.dataTransfer, [
            joinGitFilePath(worktreePath, node.path)
          ])
          if (sourceWorkspaceId) {
            writeWorkspaceFileDragSourceForWorkspace(event.dataTransfer, sourceWorkspaceId)
          }
          event.dataTransfer.effectAllowed = 'copy'
        }}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
          onClick={() => onToggleDirectory(node.key)}
          aria-expanded={!isCollapsed}
        >
          <ChevronDown
            className={cn('size-3 shrink-0 transition-transform', isCollapsed && '-rotate-90')}
          />
          {viewedCheckboxSlot}
          <FolderIcon folderPath={node.name} open={!isCollapsed} className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </button>
        {viewedCheckbox}
        <span className="w-4 shrink-0 text-center text-[10px] font-bold tabular-nums text-muted-foreground/80">
          {visibleFileCount ?? node.fileCount}
        </span>
      </div>
    )
  }

  const sectionKey = getCombinedDiffFileTreeSectionKey(mode, node.entry)
  const fileName = basename(node.entry.path)
  const parentDir = dirname(node.entry.path)
  const dirPath = parentDir === '.' ? '' : parentDir
  const status = node.entry.status as GitFileStatus
  const disabled = !sectionIndexByKey.has(sectionKey)

  return (
    <div
      data-list-fold-key={node.key}
      className={cn(
        'relative transition-colors',
        !disabled && 'hover:bg-accent/40',
        activeSectionKey === sectionKey && 'bg-accent/60'
      )}
    >
      <button
        type="button"
        className="group flex w-full min-w-0 cursor-pointer items-center gap-1 py-1 pr-3 text-left text-xs disabled:cursor-default disabled:opacity-50"
        style={{ paddingLeft: `${indentPx}px` }}
        disabled={disabled}
        draggable={!disabled}
        onDragStart={(event) => {
          if (disabled) {
            event.preventDefault()
            return
          }
          writeWorkspaceFileDragPaths(event.dataTransfer, [
            joinGitFilePath(worktreePath, node.entry.path)
          ])
          if (sourceWorkspaceId) {
            writeWorkspaceFileDragSourceForWorkspace(event.dataTransfer, sourceWorkspaceId)
          }
          event.dataTransfer.effectAllowed = 'copy'
        }}
        onClick={() => onNavigate(node.entry)}
      >
        {viewedCheckboxSlot}
        {createElement(FileTypeIcon, {
          filePath: node.entry.path,
          className: 'size-3.5 shrink-0',
          style: { color: STATUS_COLORS[status] }
        })}
        <span className="min-w-0 flex-1 truncate">
          <span className="text-foreground">{fileName}</span>
          {dirPath && <span className="ml-1.5 text-[11px] text-muted-foreground">{dirPath}</span>}
        </span>
        <span
          className="w-4 shrink-0 text-center text-[10px] font-bold"
          style={{ color: STATUS_COLORS[status] }}
        >
          {STATUS_LABELS[status]}
        </span>
      </button>
      {viewedCheckbox}
    </div>
  )
})
