import { useLatchedOpen } from '@/hooks/use-latched-open'
import React from 'react'
import { ChevronRight, CircleAlert, CircleSlash, Link, Loader2 } from 'lucide-react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import {
  writeWorkspaceFileDragPaths,
  writeWorkspaceFileDragSourceIfResolved,
  type WorkspaceFileDragSource
} from '@/lib/files/drop/workspace-file-drag'
import type { GitFileStatus } from '#shared/git/status/git-status-types'
import { STATUS_LABELS } from '#shared/git/status/git-status-labels'
import { fileExplorerIndent } from '../tree/file-explorer-indent'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { useFileExplorerRowDrag } from '../mutations/useFileExplorerRowDrag'
import { useTranslate } from '@/i18n/use-translate'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { createMultiSelectDragGhost } from '../mutations/file-explorer-multi-drag-image'
import { isFileExplorerSecondaryClick } from '../selection/file-explorer-selection'
import { canDragOutFile, writeFileExplorerDragOut } from '../mutations/file-explorer-drag-out'
import { FileExplorerRowContextMenu } from './file-explorer-row-context-menu'
import { splitFileExplorerRowName } from './file-explorer-row-name-split'

export type FileExplorerRowProps = {
  node: TreeNode
  displayDepthOffset?: number
  compactSegment?: { first: boolean; last: boolean; tail: TreeNode; expanded: boolean }
  isDropTarget?: boolean
  isExpanded: boolean
  isLoading: boolean
  /** Distinguish failed reads from empty folders. */
  loadError?: string | null
  isSelected: boolean
  isFlashing: boolean
  selectedPaths: Set<string>
  nodeStatus: GitFileStatus | null
  statusColor: string | null
  isIgnored: boolean
  deleteShortcutLabel: string
  connectionId?: string | null
  sourceWorkspaceId?: string | null
  /** Resolved at dragstart so the virtualized list pays nothing per render. */
  resolveDragSourceOwner?: (
    paths: readonly string[]
  ) => Omit<WorkspaceFileDragSource, 'workspaceId'> | null
  runtimeDownloadContext?: RuntimeFileOperationArgs | null
  canCollapseFolderSubtree: boolean
  targetDir: string
  targetDepth: number
  selectionSize: number
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  onDoubleClick: () => void
  onViewFile: () => void
  onContextMenuSelect: () => void
  onCopyPaths: (pathKind: 'absolute' | 'relative') => void
  onStartNew: (type: 'file' | 'folder', dir: string, depth: number) => void
  onStartRename: (node: TreeNode) => void
  onDuplicate: (node: TreeNode) => void
  onAddFolderAsProject: () => void
  canAddAsProject: boolean
  onOpenInTerminal: () => void
  onRequestDelete: () => void
  onCollapseFolderSubtree: () => void
  onFindInFolder: () => void
  onMoveDrop: (sourcePath: string, destDir: string) => void
  onDragTargetChange: (dir: string | null) => void
  onDragSourceChange: (path: string | null) => void
  onDragExpandDir: (dirPath: string) => void
  onNativeDragTargetChange: React.Dispatch<React.SetStateAction<string | null>>
  onNativeDragExpandDir: (dirPath: string) => void
}

/** Offsets visual indentation for a scoped tree without changing the node paths passed to file actions. */
export function FileExplorerRow({
  node,
  displayDepthOffset = 0,
  compactSegment,
  isDropTarget,
  isExpanded,
  isLoading,
  loadError = null,
  isSelected,
  isFlashing,
  selectedPaths,
  nodeStatus,
  statusColor,
  isIgnored,
  deleteShortcutLabel,
  connectionId,
  sourceWorkspaceId,
  resolveDragSourceOwner,
  runtimeDownloadContext,
  canCollapseFolderSubtree,
  targetDir,
  targetDepth,
  selectionSize,
  onClick,
  onDoubleClick,
  onViewFile,
  onContextMenuSelect,
  onCopyPaths,
  onStartNew,
  onStartRename,
  onDuplicate,
  onAddFolderAsProject,
  canAddAsProject,
  onOpenInTerminal,
  onRequestDelete,
  onCollapseFolderSubtree,
  onFindInFolder,
  onMoveDrop,
  onDragTargetChange,
  onDragSourceChange,
  onDragExpandDir,
  onNativeDragTargetChange,
  onNativeDragExpandDir
}: FileExplorerRowProps): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const menuRowRef = React.useRef<HTMLButtonElement | null>(null)
  const hasOpenedMenu = useLatchedOpen(menuOpen)
  const showLoadError = node.isDirectory && isExpanded && !isLoading && loadError !== null
  const rowDropDir = node.isDirectory ? node.path : targetDir
  const [nameHead, nameTail] = React.useMemo(() => splitFileExplorerRowName(node.name), [node.name])
  const { setRowDragNode, handleDragOver, handleDragEnter, handleDragLeave, handleDrop } =
    useFileExplorerRowDrag({
      rowDropDir,
      isDirectory: node.isDirectory,
      nodePath: node.path,
      isExpanded,
      onDragTargetChange,
      onDragExpandDir,
      onNativeDragTargetChange,
      onNativeDragExpandDir,
      onMoveDrop
    })

  return (
    <ContextMenu
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (!open) {
          return
        }
        window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
        onContextMenuSelect()
      }}
    >
      <ContextMenuTrigger asChild>
        <button
          data-file-explorer-row=""
          data-compact-path={compactSegment ? node.path : undefined}
          data-compact-tail={compactSegment?.last || undefined}
          title={compactSegment ? node.relativePath : undefined}
          data-selected={isSelected ? 'true' : undefined}
          data-drop-target={isDropTarget ? 'true' : undefined}
          data-flashing={isFlashing ? 'true' : undefined}
          className={cn(
            'relative isolate flex h-[26px] items-center gap-1 rounded-sm py-1 text-left text-xs transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:-z-10 before:rounded-sm before:content-[""] before:transition-colors',
            compactSegment
              ? 'min-w-0 hover:underline before:inset-x-0'
              : 'w-full px-2 before:inset-x-1.5',
            compactSegment && !compactSegment.first && 'gap-0.5 pl-0.5',
            compactSegment?.last && 'grow',
            !isSelected && 'hover:before:bg-accent hover:text-foreground',
            isSelected && 'text-accent-foreground',
            isDropTarget &&
              node.isDirectory &&
              'before:outline-1 before:-outline-offset-1 before:outline-ring'
          )}
          style={
            compactSegment
              ? undefined
              : {
                  paddingLeft: fileExplorerIndent(node.depth - displayDepthOffset),
                  paddingRight: 'calc(var(--card-gutter) + 0.5rem)'
                }
          }
          ref={setRowDragNode}
          onContextMenu={(event) => {
            menuRowRef.current = event.currentTarget
          }}
          // The OS-drop owner reads the target folder here at drop time.
          data-file-explorer-drop-dir={rowDropDir}
          draggable
          onDragStart={(event) => {
            const paths =
              selectedPaths.has(node.path) && selectedPaths.size > 1
                ? [...selectedPaths]
                : [node.path]
            writeWorkspaceFileDragPaths(event.dataTransfer, paths, node.path)
            const sourceOwner = resolveDragSourceOwner?.(paths)
            writeWorkspaceFileDragSourceIfResolved(
              event.dataTransfer,
              sourceWorkspaceId,
              sourceOwner?.executionHostId,
              sourceOwner?.runtimeEnvironmentId
            )
            if (canDragOutFile(node, paths.length)) {
              writeFileExplorerDragOut(event.dataTransfer, node)
            }
            event.dataTransfer.effectAllowed = 'copyMove'
            onDragSourceChange(node.path)

            if (paths.length > 1) {
              const btn = event.currentTarget
              const rowW = btn.getBoundingClientRect().width
              const ghost = createMultiSelectDragGhost(paths, rowW)

              document.body.appendChild(ghost)
              event.dataTransfer.setDragImage(ghost, 12, 12)
              setTimeout(() => document.body.removeChild(ghost), 0)
            }
          }}
          onDragEnd={() => onDragSourceChange(null)}
          onDragOver={handleDragOver}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={(e) => {
            if (!menuOpen) {
              onClick(e)
            }
          }}
          onDoubleClick={(e) => {
            if (!menuOpen && !isFileExplorerSecondaryClick(e)) {
              onDoubleClick()
            }
          }}
        >
          {compactSegment && !compactSegment.first ? (
            <span aria-hidden="true" className="text-muted-foreground">
              /
            </span>
          ) : node.isDirectory ? (
            <span data-folder-toggle="" className="flex shrink-0 items-center gap-1">
              <ChevronRight
                className={cn(
                  'size-3 shrink-0 text-muted-foreground transition-transform',
                  (compactSegment?.expanded ?? isExpanded) && 'rotate-90'
                )}
              />
              {isLoading ? (
                <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
              ) : showLoadError ? (
                <CircleAlert className="size-3 shrink-0 text-destructive" />
              ) : (
                <FolderIcon
                  folderPath={compactSegment?.tail.name ?? node.name}
                  open={compactSegment?.expanded ?? isExpanded}
                  className="size-3 shrink-0 text-muted-foreground"
                />
              )}
            </span>
          ) : (
            <>
              <span className="size-3 shrink-0" />
              {node.isSymlink ? (
                <Link className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                React.createElement(FileTypeIcon, {
                  filePath: node.relativePath || node.name,
                  className: 'size-3 shrink-0 text-muted-foreground'
                })
              )}
            </>
          )}
          <span
            title={node.name}
            className={cn(
              nameTail ? 'flex min-w-0' : 'truncate',
              isSelected && !nodeStatus && !isIgnored && 'text-accent-foreground',
              // Reserve space for italic overhang so truncation does not clip the final letter.
              isIgnored && 'italic pr-0.5'
            )}
            style={
              nodeStatus
                ? { color: statusColor ?? undefined }
                : isIgnored
                  ? { color: 'var(--git-decoration-ignored)' }
                  : undefined
            }
          >
            {nameTail ? (
              <>
                <span className="sr-only">{node.name}</span>
                {/* whitespace-pre: a space at the split would collapse at the edge of a flex item. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    'min-w-0 overflow-hidden text-ellipsis whitespace-pre',
                    isIgnored && 'pr-0.5 -mr-0.5'
                  )}
                >
                  {nameHead}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'max-w-full shrink-0 overflow-hidden text-ellipsis whitespace-pre',
                    isIgnored && 'pr-0.5'
                  )}
                >
                  {nameTail}
                </span>
              </>
            ) : (
              node.name
            )}
          </span>
          {showLoadError ? (
            <span className="w-0 flex-1 truncate text-destructive" title={loadError}>
              {loadError}
            </span>
          ) : null}
          {compactSegment && !compactSegment.last ? null : nodeStatus ? (
            <span
              className="ml-auto shrink-0 text-[10px] font-semibold tracking-wide"
              style={{ color: statusColor ?? undefined }}
            >
              {STATUS_LABELS[nodeStatus]}
            </span>
          ) : isIgnored ? (
            <CircleSlash
              aria-label={t(
                'auto.components.right.sidebar.FileExplorerRow.e26010014a',
                'Ignored by .gitignore'
              )}
              className="ml-auto size-3 shrink-0"
              style={{ color: 'var(--git-decoration-ignored)' }}
            />
          ) : null}
        </button>
      </ContextMenuTrigger>
      {hasOpenedMenu ? (
        <FileExplorerRowContextMenu
          node={node}
          isExpanded={isExpanded}
          deleteShortcutLabel={deleteShortcutLabel}
          connectionId={connectionId}
          runtimeDownloadContext={runtimeDownloadContext}
          canCollapseFolderSubtree={canCollapseFolderSubtree}
          targetDir={targetDir}
          targetDepth={targetDepth}
          selectionSize={selectionSize}
          onViewFile={onViewFile}
          onCopyPaths={onCopyPaths}
          onStartNew={onStartNew}
          onStartRename={onStartRename}
          onDuplicate={onDuplicate}
          onAddFolderAsProject={onAddFolderAsProject}
          canAddAsProject={canAddAsProject}
          onOpenInTerminal={onOpenInTerminal}
          onRequestDelete={onRequestDelete}
          onCollapseFolderSubtree={onCollapseFolderSubtree}
          onFindInFolder={onFindInFolder}
          getRow={() => menuRowRef.current}
        />
      ) : null}
    </ContextMenu>
  )
}
