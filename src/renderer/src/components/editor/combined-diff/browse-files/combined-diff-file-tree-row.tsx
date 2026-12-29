import { createElement, memo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { History, ChevronDown } from 'lucide-react'
import { STATUS_COLORS } from '@/lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import type { SourceControlTreeNode } from '../../../../../../shared/source-control/listing/source-control-tree'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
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

export const CombinedDiffFileTreeRow = memo(function CombinedDiffFileTreeRow({
  node,
  mode,
  worktreePath,
  sourceWorkspaceId,
  changedSinceViewed,
  activeSectionKey,
  sectionIndexByKey,
  isCollapsed,
  visibleFileCount,
  onToggleDirectory,
  onNavigate
}: {
  node: CombinedDiffTreeNode
  mode: CombinedDiffFileTreeMode
  worktreePath: string
  sourceWorkspaceId?: string
  changedSinceViewed?: boolean
  activeSectionKey: string | null
  sectionIndexByKey: ReadonlyMap<string, number>
  isCollapsed: boolean
  visibleFileCount?: number
  onToggleDirectory: (key: string) => void
  onNavigate: (entry: CombinedDiffFileTreeEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (node.type === 'directory') {
    return (
      <div
        data-list-fold-key={node.key}
        className="group relative flex w-full items-center gap-1 py-1 pr-3 text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        style={{
          paddingLeft: `${node.depth * COMBINED_DIFF_TREE_INDENT_PX + COMBINED_DIFF_TREE_DIRECTORY_PADDING_PX}px`
        }}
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
          <FolderIcon folderPath={node.name} open={!isCollapsed} className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </button>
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
    <button
      type="button"
      data-list-fold-key={node.key}
      className={cn(
        'group flex w-full min-w-0 cursor-pointer items-center gap-1 py-1 pr-3 text-left text-xs transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent',
        activeSectionKey === sectionKey && 'bg-accent/60'
      )}
      style={{
        paddingLeft: `${node.depth * COMBINED_DIFF_TREE_INDENT_PX + COMBINED_DIFF_TREE_FILE_PADDING_PX}px`
      }}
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
      {createElement(FileTypeIcon, {
        filePath: node.entry.path,
        className: 'size-3.5 shrink-0',
        style: { color: STATUS_COLORS[status] }
      })}
      <span className="min-w-0 flex-1 truncate">
        <span className="text-foreground">{fileName}</span>
        {dirPath && <span className="ml-1.5 text-[11px] text-muted-foreground">{dirPath}</span>}
      </span>
      {changedSinceViewed && (
        <History
          role="img"
          aria-label={t('github.viewed.changed', 'Changed since viewed')}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      )}
      <span
        className="w-4 shrink-0 text-center text-[10px] font-bold"
        style={{ color: STATUS_COLORS[status] }}
      >
        {STATUS_LABELS[status]}
      </span>
    </button>
  )
})
