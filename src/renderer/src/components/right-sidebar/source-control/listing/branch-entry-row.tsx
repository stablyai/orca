import React from 'react'
import { MessageSquare } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { basename, dirname, joinGitFilePath } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { writeWorkspaceFileDragPaths } from '@/lib/files/drop/workspace-file-drag'
import { writeWorkspaceFileDragSourceForWorkspace } from '@/lib/files/drop/workspace-file-drag-source'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { DiffLineCounts } from './diff-line-counts'
import { reviewNoteCountTitle } from './review-note-count-title'
import { SourceControlEntryContextMenu } from './entry-context-menu'
import { toPermanentSourceControlRowOpenEvent, type SourceControlRowOpenEvent } from './split-open'
import {
  getSourceControlRowHighlightClass,
  SOURCE_CONTROL_TREE_FILE_PADDING_PX,
  SOURCE_CONTROL_TREE_INDENT_PX
} from './row-layout'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import { useTranslate } from '@/i18n/use-translate'

export const BranchEntryRow = React.memo(function BranchEntryRow({
  entry,
  currentWorktreeId,
  worktreePath,
  depth = 0,
  isOpenFile = false,
  onRevealInExplorer,
  connectionId,
  onOpen,
  commentCount,
  showPathHint = true,
  workingFileAbsent = false
}: {
  entry: GitBranchChangeEntry
  currentWorktreeId: string
  worktreePath: string
  depth?: number
  isOpenFile?: boolean
  onRevealInExplorer: (worktreeId: string, absolutePath: string) => void
  connectionId?: string | null
  onOpen: (entry: GitBranchChangeEntry, event?: SourceControlRowOpenEvent) => void
  commentCount: number
  showPathHint?: boolean
  /** The uncommitted status shows this path gone from the working tree. */
  workingFileAbsent?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const fileName = basename(entry.path)
  const parentDir = dirname(entry.path)
  const dirPath = parentDir === '.' ? '' : parentDir

  return (
    <SourceControlEntryContextMenu
      currentWorktreeId={currentWorktreeId}
      absolutePath={joinGitFilePath(worktreePath, entry.path)}
      relativePath={entry.path}
      hasWorkingTreeFile={entry.status !== 'deleted' && !workingFileAbsent}
      connectionId={connectionId}
      onView={() => onOpen(entry)}
      onRevealInExplorer={onRevealInExplorer}
    >
      <div
        data-source-control-path={entry.path}
        data-source-control-area="branch"
        data-current={isOpenFile ? 'true' : undefined}
        className={cn(
          'group flex cursor-pointer items-center gap-1 pr-3 py-1 transition-colors',
          getSourceControlRowHighlightClass(isOpenFile)
        )}
        style={{
          paddingLeft: `${depth * SOURCE_CONTROL_TREE_INDENT_PX + SOURCE_CONTROL_TREE_FILE_PADDING_PX}px`
        }}
        draggable
        onDragStart={(e) => {
          const absolutePath = joinGitFilePath(worktreePath, entry.path)
          writeWorkspaceFileDragPaths(e.dataTransfer, [absolutePath])
          writeWorkspaceFileDragSourceForWorkspace(e.dataTransfer, currentWorktreeId)
          e.dataTransfer.effectAllowed = 'copy'
        }}
        onClick={(e) => onOpen(entry, e)}
        onDoubleClick={(e) => onOpen(entry, toPermanentSourceControlRowOpenEvent(e))}
      >
        {React.createElement(FileTypeIcon, {
          filePath: entry.path,
          className: 'size-3.5 shrink-0',
          style: { color: STATUS_COLORS[entry.status] }
        })}
        <span className="min-w-0 flex-1 truncate text-xs">
          <span className="text-foreground">{fileName}</span>
          {showPathHint && dirPath && (
            <span className="ml-1.5 text-[11px] text-muted-foreground">{dirPath}</span>
          )}
        </span>
        {commentCount > 0 && (
          <span
            className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground"
            title={reviewNoteCountTitle(commentCount, t)}
          >
            <MessageSquare className="size-3" />
            <span className="tabular-nums">{commentCount}</span>
          </span>
        )}
        <DiffLineCounts added={entry.added} removed={entry.removed} />
        <span
          className="w-4 shrink-0 text-center text-[10px] font-bold"
          style={{ color: STATUS_COLORS[entry.status] }}
        >
          {STATUS_LABELS[entry.status]}
        </span>
      </div>
    </SourceControlEntryContextMenu>
  )
})
