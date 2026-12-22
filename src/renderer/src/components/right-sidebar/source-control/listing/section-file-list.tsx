import React from 'react'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { DiscardAllArea } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import {
  getSubmoduleExpansionKey,
  isExpandableSubmoduleEntry,
  type RenderableSourceControlNode,
  type RenderableSubmoduleListItem
} from './submodule-expansion'
import type { SourceControlRowOpenEvent } from './split-open'
import { getSourceControlDirectoryActionPaths } from './directory-action-paths'
import { SourceControlTreeDirectoryRow } from './tree-directory-rows'
import { SubmodulePlaceholderRow } from './submodule-placeholder-row'
import { UncommittedEntryRow } from './uncommitted-entry-row'
import { VirtualizedList } from '../../../ui/virtualized-list'

const getTreeRowKey = (node: RenderableSourceControlNode): string => node.key
const getListRowKey = (row: RenderableSubmoduleListItem): string =>
  row.type === 'submodule-placeholder' ? row.key : getSubmoduleExpansionKey(row.entry)

export function SourceControlSectionFileList({
  sourceControlViewMode,
  treeRows,
  listRows,
  fileListScrollElement,
  normalizedFilter,
  isExecutingBulk,
  collapsedTreeDirs,
  toggleTreeDir,
  requestDiscardPaths,
  handleStageAllPaths,
  handleUnstagePaths,
  expandedSubmoduleKeys,
  toggleSubmodule,
  currentWorktreeId,
  worktreePath,
  selectedKeySet,
  activeOpenRowKeys,
  handleSelect,
  handleContextMenu,
  revealInExplorer,
  activeConnectionId,
  handleOpenDiff,
  handleOpenWorkingTreeFile,
  handleStage,
  handleResolveConflict,
  handleUnstage,
  requestDiscardEntry,
  getDiffCommentCount,
  workingTreeAbsentPaths
}: {
  sourceControlViewMode: SourceControlViewMode
  treeRows: RenderableSourceControlNode[]
  listRows: RenderableSubmoduleListItem[]
  fileListScrollElement: HTMLDivElement | null
  normalizedFilter: string
  isExecutingBulk: boolean
  collapsedTreeDirs: Set<string>
  toggleTreeDir: (key: string) => void
  requestDiscardPaths: (area: DiscardAllArea, paths: readonly string[]) => void
  handleStageAllPaths: (paths: readonly string[]) => Promise<void>
  handleUnstagePaths: (paths: readonly string[]) => Promise<void>
  expandedSubmoduleKeys: Set<string>
  toggleSubmodule: (entry: Pick<GitStatusEntry, 'area' | 'path'>) => void
  currentWorktreeId: string
  worktreePath: string
  selectedKeySet: ReadonlySet<string>
  activeOpenRowKeys: ReadonlySet<string>
  handleSelect: (event: React.MouseEvent, key: string, entry: GitStatusEntry) => void
  handleContextMenu: (key: string) => void
  revealInExplorer: (worktreeId: string, absolutePath: string) => void
  activeConnectionId: string | null
  handleOpenDiff: (entry: GitStatusEntry, event?: SourceControlRowOpenEvent) => void
  handleOpenWorkingTreeFile: (entry: GitStatusEntry) => void
  handleStage: (path: string) => Promise<void>
  handleResolveConflict: (entry: GitStatusEntry, resolution: ConflictResolution) => Promise<void>
  handleUnstage: (path: string, oldPath?: string) => Promise<void>
  requestDiscardEntry: (entry: GitStatusEntry) => void
  getDiffCommentCount: (path: string) => number
  workingTreeAbsentPaths: ReadonlySet<string>
}): React.JSX.Element {
  return sourceControlViewMode === 'tree' ? (
    <VirtualizedList
      rows={treeRows}
      scrollElement={fileListScrollElement}
      getRowKey={getTreeRowKey}
      renderRow={(node) => {
        if (node.type === 'submodule-placeholder') {
          return (
            <SubmodulePlaceholderRow
              key={node.key}
              depth={node.depth}
              state={node.state}
              message={node.message}
            />
          )
        }
        if (node.type === 'directory') {
          return (
            <SourceControlTreeDirectoryRow
              key={node.key}
              node={node}
              actionPaths={getSourceControlDirectoryActionPaths(node)}
              hideBulkActions={Boolean(normalizedFilter)}
              isExecutingBulk={isExecutingBulk}
              isCollapsed={collapsedTreeDirs.has(node.key)}
              onToggleDirectory={toggleTreeDir}
              onRequestDiscardPaths={requestDiscardPaths}
              onStagePaths={handleStageAllPaths}
              onUnstagePaths={handleUnstagePaths}
            />
          )
        }
        const submoduleExpansion = isExpandableSubmoduleEntry(node.entry)
          ? {
              isExpanded: expandedSubmoduleKeys.has(getSubmoduleExpansionKey(node.entry)),
              onToggle: () => toggleSubmodule(node.entry)
            }
          : undefined
        return (
          <UncommittedEntryRow
            key={node.key}
            entryKey={node.key}
            entry={node.entry}
            currentWorktreeId={currentWorktreeId}
            worktreePath={worktreePath}
            depth={node.depth}
            selected={selectedKeySet.has(node.key)}
            isOpenFile={activeOpenRowKeys.has(node.key)}
            onSelect={handleSelect}
            onContextMenu={handleContextMenu}
            onRevealInExplorer={revealInExplorer}
            connectionId={activeConnectionId}
            onOpen={handleOpenDiff}
            onOpenFile={handleOpenWorkingTreeFile}
            onStage={handleStage}
            onResolveConflict={handleResolveConflict}
            onUnstage={handleUnstage}
            onDiscard={requestDiscardEntry}
            commentCount={getDiffCommentCount(node.entry.path)}
            workingFileAbsent={workingTreeAbsentPaths.has(node.entry.path)}
            showPathHint={false}
            submoduleExpansion={submoduleExpansion}
          />
        )
      }}
    />
  ) : (
    <VirtualizedList
      rows={listRows}
      scrollElement={fileListScrollElement}
      getRowKey={getListRowKey}
      renderRow={(row) => {
        if (row.type === 'submodule-placeholder') {
          return (
            <SubmodulePlaceholderRow
              key={row.key}
              depth={row.depth}
              state={row.state}
              message={row.message}
            />
          )
        }
        const entry = row.entry
        const key = getListRowKey(row)
        const submoduleExpansion = isExpandableSubmoduleEntry(entry)
          ? {
              isExpanded: expandedSubmoduleKeys.has(getSubmoduleExpansionKey(entry)),
              onToggle: () => toggleSubmodule(entry)
            }
          : undefined
        return (
          <UncommittedEntryRow
            key={key}
            entryKey={key}
            entry={entry}
            currentWorktreeId={currentWorktreeId}
            worktreePath={worktreePath}
            depth={entry.submoduleRoot ? 1 : 0}
            selected={selectedKeySet.has(key)}
            isOpenFile={activeOpenRowKeys.has(key)}
            onSelect={handleSelect}
            onContextMenu={handleContextMenu}
            onRevealInExplorer={revealInExplorer}
            connectionId={activeConnectionId}
            onOpen={handleOpenDiff}
            onOpenFile={handleOpenWorkingTreeFile}
            onStage={handleStage}
            onResolveConflict={handleResolveConflict}
            onUnstage={handleUnstage}
            onDiscard={requestDiscardEntry}
            commentCount={getDiffCommentCount(entry.path)}
            workingFileAbsent={workingTreeAbsentPaths.has(entry.path)}
            submoduleExpansion={submoduleExpansion}
          />
        )
      }}
    />
  )
}
