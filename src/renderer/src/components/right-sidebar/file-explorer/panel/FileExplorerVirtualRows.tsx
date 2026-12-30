import React from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { dirname } from '@/lib/path'
import { cn } from '@/lib/class-names'
import type { GitFileStatus } from '../../../../../../shared/git/status/git-status-types'
import { fileExplorerIndent } from '../tree/file-explorer-indent'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { FileExplorerRow, type FileExplorerRowProps } from './FileExplorerRow'
import { InlineInputRow, type InlineInput } from '../mutations/file-explorer-inline-input-row'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import {
  getPathDecoration,
  shouldShowIgnoredDecoration
} from '../../../../../../shared/git/status/git-path-decoration'
import type {
  DirCache,
  FileExplorerOperationOwner,
  TreeNode
} from '@/lib/files/explorer/file-explorer-types'
import { useFileExplorerShownReadError } from '../tree/use-file-explorer-shown-read-error'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { getFileExplorerOperationExecutionHostId } from '@/lib/files/explorer/file-explorer-operation-owner'
import { findFirstOtherBotHomePath } from '../tree/bot-home-file-grouping'
import { classifyBotHomeEntry } from '#shared/bots/temp-files/bot-temp-files'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'

type NodeActions = {
  onClick: (node: TreeNode, event: React.MouseEvent<HTMLButtonElement>) => void
  onDoubleClick: (node: TreeNode) => void
  onViewFile: (node: TreeNode) => void
  onContextMenuSelect: (node: TreeNode) => void
  onCopyPaths: (node: TreeNode, pathKind: 'absolute' | 'relative') => void
  onAddFolderAsProject: (node: TreeNode) => void
  onOpenInTerminal: (node: TreeNode) => void
  onRequestDelete: (node: TreeNode) => void
  onCollapseFolderSubtree: (node: TreeNode) => void
  onFindInFolder: (node: TreeNode) => void
}

type FileExplorerVirtualRowsProps = NodeActions & {
  virtualizer: Virtualizer<HTMLDivElement, Element>
  inlineInputIndex: number
  rowProjection: FileExplorerRowProjection
  displayDepthOffset?: number
  inlineInput: InlineInput | null
  handleInlineSubmit: (value: string) => void
  dismissInlineInput: () => void
  folderStatusByRelativePath: Map<string, GitFileStatus | null>
  statusByRelativePath: Map<string, GitFileStatus>
  ignoredByRelativePath: Set<string>
  expanded: Set<string>
  canCollapseFolderSubtree?: boolean
  loadingDirPaths: ReadonlySet<string>
  selectedPaths: Set<string>
  activeFileId: string | null
  flashingPath: string | null
  deleteShortcutLabel: string
  connectionId?: string | null
  sourceWorkspaceId?: string | null
  /** Cached ownership for selected paths hidden by collapse or filtering. */
  dirCache?: Record<string, DirCache>
  runtimeDownloadContext?: RuntimeFileOperationArgs | null
  onStartNew: (type: 'file' | 'folder', parentPath: string, depth: number) => void
  onStartRename: (node: TreeNode) => void
  onDuplicate: (node: TreeNode) => void
  canAddFolderAsProject: (node: TreeNode) => boolean
  onMoveDrop: (sourcePath: string, destDir: string) => void
  onDragTargetChange: (dir: string | null) => void
  onDragSourceChange: (path: string | null) => void
  onDragExpandDir: (dirPath: string) => void
  onNativeDragTargetChange: React.Dispatch<React.SetStateAction<string | null>>
  onNativeDragExpandDir: (dirPath: string) => void
  dropTargetDir: string | null
  dragSourcePath: string | null
  nativeDropTargetDir: string | null
  botHomePinnedFiles?: readonly string[] | null
  onToggleBotHomePin?: (entryName: string, nextPinned: boolean) => void
}

/** Hidden selections still drag; fall back to cached host ownership when the projection omits them. */
function getDraggedPathOperationOwner(
  rowProjection: FileExplorerRowProjection,
  dirCache: Record<string, DirCache> | undefined,
  path: string
): FileExplorerOperationOwner | undefined {
  const visibleOwner = rowProjection.getRowByPath(path)?.operationOwner
  if (visibleOwner || !dirCache) {
    return visibleOwner
  }
  const parent = dirCache[dirname(path)]
  return parent?.children.find((child) => child.path === path)?.operationOwner
}

/** Mixed-host drags have no single source owner; leave it null so the drop target fails closed. */
function resolveDragSourceOwner(
  rowProjection: FileExplorerRowProjection,
  dirCache: Record<string, DirCache> | undefined,
  paths: readonly string[]
): Omit<WorkspaceFileDragSource, 'workspaceId'> | null {
  let sourceOwner: Omit<WorkspaceFileDragSource, 'workspaceId'> | null = null
  for (const path of paths) {
    const owner = getDraggedPathOperationOwner(rowProjection, dirCache, path)
    const executionHostId = getFileExplorerOperationExecutionHostId(owner)
    const runtimeEnvironmentId = owner?.kind === 'runtime' ? owner.environmentId : undefined
    if (
      !executionHostId ||
      (sourceOwner &&
        (executionHostId !== sourceOwner.executionHostId ||
          runtimeEnvironmentId !== sourceOwner.runtimeEnvironmentId))
    ) {
      return null
    }
    sourceOwner = { executionHostId, ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {}) }
  }
  return sourceOwner
}

const NO_DRAG_SELECTION = new Set<string>()

type VirtualFileExplorerRowProps = Omit<
  FileExplorerRowProps,
  keyof NodeActions | 'compactSegment'
> &
  NodeActions & {
    compactTail?: TreeNode
    compactFirst: boolean
    compactExpanded: boolean
  }

// Bind actions inside the memoized row so scrolling only creates handlers for new rows.
const VirtualFileExplorerRow = React.memo(function VirtualFileExplorerRow(
  props: VirtualFileExplorerRowProps
) {
  const { compactTail, compactFirst, compactExpanded, ...row } = props
  const { node } = row
  return (
    <FileExplorerRow
      {...row}
      compactSegment={
        compactTail
          ? {
              first: compactFirst,
              last: node.path === compactTail.path,
              tail: compactTail,
              expanded: compactExpanded
            }
          : undefined
      }
      onClick={(event) => {
        if (
          compactTail &&
          event.target instanceof Element &&
          event.target.closest('[data-folder-toggle]')
        ) {
          event.currentTarget.parentElement
            ?.querySelector<HTMLButtonElement>('[data-compact-tail]')
            ?.focus({ preventScroll: true })
          props.onClick(compactTail, event)
        } else {
          props.onClick(node, event)
        }
      }}
      onDoubleClick={() => props.onDoubleClick(node)}
      onViewFile={() => props.onViewFile(node)}
      onContextMenuSelect={() => props.onContextMenuSelect(node)}
      onCopyPaths={(pathKind) => props.onCopyPaths(node, pathKind)}
      onAddFolderAsProject={() => props.onAddFolderAsProject(node)}
      onOpenInTerminal={() => props.onOpenInTerminal(node)}
      onRequestDelete={() => props.onRequestDelete(node)}
      onCollapseFolderSubtree={() => props.onCollapseFolderSubtree(node)}
      onFindInFolder={() => props.onFindInFolder(node)}
    />
  )
})

export function FileExplorerVirtualRows(props: FileExplorerVirtualRowsProps): React.JSX.Element {
  const shownReadError = useFileExplorerShownReadError()
  const {
    virtualizer,
    inlineInputIndex,
    rowProjection,
    displayDepthOffset = 0,
    inlineInput,
    handleInlineSubmit,
    dismissInlineInput,
    folderStatusByRelativePath,
    statusByRelativePath,
    ignoredByRelativePath,
    expanded,
    canCollapseFolderSubtree = true,
    loadingDirPaths,
    selectedPaths,
    activeFileId,
    flashingPath,
    deleteShortcutLabel,
    connectionId,
    sourceWorkspaceId,
    dirCache,
    runtimeDownloadContext,
    onClick,
    onDoubleClick,
    onViewFile,
    onContextMenuSelect,
    onCopyPaths,
    onStartNew,
    onStartRename,
    onDuplicate,
    onAddFolderAsProject,
    canAddFolderAsProject,
    onOpenInTerminal,
    onRequestDelete,
    onCollapseFolderSubtree,
    onFindInFolder,
    onMoveDrop,
    onDragTargetChange,
    onDragSourceChange,
    onDragExpandDir,
    onNativeDragTargetChange,
    onNativeDragExpandDir,
    dropTargetDir,
    dragSourcePath,
    nativeDropTargetDir,
    botHomePinnedFiles = null,
    onToggleBotHomePin
  } = props

  const firstOtherBotHomePath = React.useMemo(
    () => findFirstOtherBotHomePath(rowProjection, botHomePinnedFiles),
    [botHomePinnedFiles, rowProjection]
  )

  const visibleSelectionCount = rowProjection.countVisiblePaths(selectedPaths)
  // These actions need the current selection and directory listing only at event time.
  const resolveSourceOwner = useLatestHandler((paths: readonly string[]) =>
    resolveDragSourceOwner(rowProjection, dirCache, paths)
  )
  const moveDrop = useLatestHandler(onMoveDrop)
  const requestDelete = useLatestHandler(onRequestDelete)

  return (
    <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      {virtualizer.getVirtualItems().map((vItem) => {
        const isInlineRow = inlineInputIndex >= 0 && vItem.index === inlineInputIndex
        const rowIndex =
          !isInlineRow && inlineInputIndex >= 0 && vItem.index > inlineInputIndex
            ? vItem.index - 1
            : vItem.index
        const node = isInlineRow ? null : rowProjection.getRowAtIndex(rowIndex)
        if (!isInlineRow && !node) {
          return null
        }

        const showInline =
          isInlineRow ||
          (inlineInput?.type === 'rename' && node && inlineInput.existingPath === node.path)
        const inlineDepth = isInlineRow ? inlineInput!.depth : (node?.depth ?? 0)

        if (showInline) {
          return (
            <div
              key={vItem.key}
              data-index={vItem.index}
              className="absolute left-0 right-0"
              style={{ height: vItem.size, transform: `translateY(${vItem.start}px)` }}
            >
              <InlineInputRow
                depth={
                  inlineDepth -
                  displayDepthOffset -
                  rowProjection.getCompactedLevels(inlineInput!.parentPath)
                }
                inlineInput={inlineInput!}
                onSubmit={handleInlineSubmit}
                onCancel={dismissInlineInput}
              />
            </div>
          )
        }

        const row = node!
        const segments = row.segments
        const rowDir = row.isDirectory ? row.path : dirname(row.path)
        const offset = displayDepthOffset + rowProjection.getCompactedLevels(rowDir)
        const renderRow = (n: TreeNode, index: number): React.JSX.Element => {
          const selected = selectedPaths.has(n.path)
          // Paths are already normalized at construction; avoid two redundant regexes per row render.
          const normalizedRelativePath = n.relativePath
          const nodeStatus = n.isDirectory
            ? getPathDecoration(folderStatusByRelativePath, normalizedRelativePath)
            : getPathDecoration(statusByRelativePath, normalizedRelativePath)
          const isIgnored = shouldShowIgnoredDecoration(
            nodeStatus,
            ignoredByRelativePath,
            normalizedRelativePath
          )

          const rowParentDir = n.isDirectory ? n.path : rowDir
          const sourceParentDir = dragSourcePath ? dirname(dragSourcePath) : null
          const isInDropTarget =
            (dropTargetDir != null &&
              dropTargetDir === rowParentDir &&
              dropTargetDir !== sourceParentDir) ||
            (nativeDropTargetDir != null && nativeDropTargetDir === rowParentDir)
          const botHomeRole =
            botHomePinnedFiles !== null && n.depth === 0 && !segments
              ? classifyBotHomeEntry(n.name, botHomePinnedFiles)
              : null
          const botHomeGroupDivider = botHomeRole === 'other' && firstOtherBotHomePath === n.path
          return (
            <VirtualFileExplorerRow
              key={n.path}
              displayDepthOffset={offset}
              compactTail={segments ? row : undefined}
              compactFirst={index === 0}
              compactExpanded={!!segments && expanded.has(row.path)}
              isDropTarget={isInDropTarget}
              node={n}
              botHomeRole={botHomeRole}
              botHomeGroupDivider={botHomeGroupDivider}
              onToggleBotHomePin={onToggleBotHomePin}
              isExpanded={expanded.has(n.path)}
              isLoading={n.isDirectory && loadingDirPaths.has(n.path)}
              loadError={n.isDirectory ? shownReadError(dirCache?.[n.path]?.error ?? null) : null}
              isSelected={selected || activeFileId === n.path}
              selectedPaths={selected ? selectedPaths : NO_DRAG_SELECTION}
              isFlashing={flashingPath === n.path}
              nodeStatus={nodeStatus}
              statusColor={nodeStatus ? STATUS_COLORS[nodeStatus] : null}
              isIgnored={isIgnored}
              deleteShortcutLabel={deleteShortcutLabel}
              connectionId={connectionId}
              sourceWorkspaceId={sourceWorkspaceId}
              resolveDragSourceOwner={resolveSourceOwner}
              runtimeDownloadContext={runtimeDownloadContext}
              canCollapseFolderSubtree={canCollapseFolderSubtree}
              targetDir={rowParentDir}
              targetDepth={n.isDirectory ? n.depth + 1 : n.depth}
              selectionSize={selected ? visibleSelectionCount : 1}
              onClick={onClick}
              onDoubleClick={onDoubleClick}
              onViewFile={onViewFile}
              onContextMenuSelect={onContextMenuSelect}
              onCopyPaths={onCopyPaths}
              onStartNew={onStartNew}
              onStartRename={onStartRename}
              onDuplicate={onDuplicate}
              onAddFolderAsProject={onAddFolderAsProject}
              canAddAsProject={canAddFolderAsProject(n)}
              onOpenInTerminal={onOpenInTerminal}
              onRequestDelete={requestDelete}
              onCollapseFolderSubtree={onCollapseFolderSubtree}
              onFindInFolder={onFindInFolder}
              onMoveDrop={moveDrop}
              onDragTargetChange={onDragTargetChange}
              onDragSourceChange={onDragSourceChange}
              onDragExpandDir={onDragExpandDir}
              onNativeDragTargetChange={onNativeDragTargetChange}
              onNativeDragExpandDir={onNativeDragExpandDir}
            />
          )
        }
        return (
          <div
            key={vItem.key}
            data-index={vItem.index}
            className={cn(
              'absolute left-0 right-0',
              segments && 'flex items-center overflow-hidden pr-2'
            )}
            style={{
              height: vItem.size,
              transform: `translateY(${vItem.start}px)`,
              paddingLeft: segments ? fileExplorerIndent(row.depth - offset) : undefined
            }}
          >
            {segments ? segments.map(renderRow) : renderRow(row, 0)}
          </div>
        )
      })}
    </div>
  )
}
