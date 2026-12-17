import type React from 'react'
import { getExplorerDisplayDepth } from '../navigation/file-explorer-display-root'
import { Button } from '@/components/ui/button'
import { dirname } from '@/lib/path'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  KEEPS_FOCUS_ATTRIBUTE,
  PANE_SURFACE_SELECTOR
} from '@/lib/overlay-interaction/focus-keeping-press'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RightSidebarExplorerView } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { FileExplorerStartingWslDistro, FileExplorerTreeStatus } from './FileExplorerTreeStatus'
import { fileExplorerStartingWslDistro } from './file-explorer-wake-reads'
import { FileExplorerVirtualRows } from '../panel/FileExplorerVirtualRows'
import { canShowAddAsProjectAction } from '../navigation/file-explorer-add-project-action'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'
import type { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import type { useFileExplorerTree } from './useFileExplorerTree'
import type { useFileExplorerTreePaneState } from './use-file-explorer-tree-pane-state'
import type { WslHostUnavailableReason } from '../../../../runtime/hosts/wsl/wsl-host-availability'
import type { WslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'

/**
 * The Files background owns no focus: a press there selects nothing, so it must not take the terminal's
 * keyboard focus. Row presses and the inline rename input keep their own behaviour.
 */
const FILE_EXPLORER_ROW_SELECTOR = '[data-file-explorer-row]'
const FOCUS_OWNING_TARGETS = `${FILE_EXPLORER_ROW_SELECTOR}, [data-slot="context-menu-trigger"], input, textarea, button`

export function isFilesTreeBackgroundPress(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || target.closest(FOCUS_OWNING_TARGETS) !== null) {
    return false
  }
  // Only a pane the press cannot unmount is worth keeping focus in; otherwise the press lands on a caret target.
  return document.activeElement?.closest(PANE_SURFACE_SELECTOR) != null
}

function keepFocusOnBackgroundPress(event: React.MouseEvent<HTMLDivElement>): void {
  if (isFilesTreeBackgroundPress(event.target)) {
    event.preventDefault()
  }
}

type FileExplorerFilesTreePaneProps = {
  activeRepo: Repo | null
  worktreePath: string | null
  displayRootPath: string | null
  /** 'search' while results cover the tree; it stays mounted to keep scroll position and caches. */
  explorerView: RightSidebarExplorerView
  activeFileId: string | null
  tree: ReturnType<typeof useFileExplorerTree>
  selection: ReturnType<typeof useFileExplorerSelection>
  paneState: ReturnType<typeof useFileExplorerTreePaneState>
  rowProjection: FileExplorerRowProjection
  ignoredByRelativePath: Set<string>
  rowExpandedPaths: Set<string>
  visibleRowCount: number
  handleExplorerBackgroundContextMenuCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  handleExplorerBackgroundDoubleClick: (event: React.MouseEvent<HTMLDivElement>) => void
  wslHostUnavailable?: WslHostUnavailableReason | null
  stoppedWslHost?: WslHostReadOutage | null
}

export function FileExplorerFilesTreePane({
  activeRepo,
  worktreePath,
  displayRootPath,
  explorerView,
  activeFileId,
  tree,
  selection,
  paneState,
  rowProjection,
  ignoredByRelativePath,
  rowExpandedPaths,
  visibleRowCount,
  handleExplorerBackgroundContextMenuCapture,
  handleExplorerBackgroundDoubleClick,
  wslHostUnavailable = null,
  stoppedWslHost = null
}: FileExplorerFilesTreePaneProps): React.JSX.Element {
  const t = useTranslate()
  const { loadingDirPaths, rootError } = tree
  const rootCache = displayRootPath ? tree.dirCache[displayRootPath] : undefined
  const { selectedPaths, preserveSelectionForContextMenu, copyPathsForNode } = selection
  const {
    scrollRef,
    runtimeDownloadContext,
    canOpenWorkspaceFileBrowserForPath,
    statusByRelativePath,
    folderStatusByRelativePath,
    deletion,
    dragDrop,
    inlineInputState,
    rowScrolling,
    handlers,
    nodeCommands,
    fileDropOwnerRef
  } = paneState
  const { inlineInput, inlineInputIndex, startNew, dismissInlineInput, handleInlineSubmit } =
    inlineInputState
  const { virtualizer, flashingPath } = rowScrolling
  const { handleClick, handleDoubleClick, handleWheelCapture } = handlers
  const {
    handleMoveDrop,
    handleDragExpandDir,
    dropTargetDir,
    setDropTargetDir,
    dragSourcePath,
    setDragSourcePath,
    isRootDragOver,
    isNativeDragOver,
    nativeDropTargetDir,
    setNativeDropTargetDir,
    handleNativeDragExpandDir,
    stopDragEdgeScroll,
    rootDragHandlers
  } = dragDrop
  const {
    handleStartRename,
    handleContextMenuDelete,
    handleDuplicate,
    handleRowClick,
    handleCollapseFolderSubtree,
    handleFindInFolder,
    handleAddFolderAsProject,
    handleOpenInTerminal
  } = nodeCommands

  // Keep the root mounted in loading/error/empty states so it can always own OS file drops.
  const isEmptyState = visibleRowCount === 0 && !inlineInput
  const isRootLoading = !rootCache || (!!displayRootPath && loadingDirPaths.has(displayRootPath))
  const isLoading = isEmptyState && isRootLoading
  const treeError = displayRootPath ? (rootCache?.error ?? null) : rootError
  const hasError = isEmptyState && !isLoading && treeError !== null
  const showTree = !isEmptyState
  // Retry cannot succeed while WSL hosts are off; offer the switch instead.
  const wslHostsTurnedOff = hasError && wslHostUnavailable === 'turned-off'
  const wslHostStopped = hasError && stoppedWslHost !== null
  // Read at render: the wake read's start and end both change loadingDirPaths, re-rendering this.
  const startingWslDistro = fileExplorerStartingWslDistro(worktreePath)

  return (
    <ScrollArea
      className={cn(
        // Radix forces inline position:relative, so size by height to let the viewport overflow.
        'h-full min-h-0',
        explorerView !== 'files' && 'pointer-events-none invisible',
        isRootDragOver &&
          explorerView === 'files' &&
          !(dragSourcePath && dirname(dragSourcePath) === displayRootPath) &&
          'bg-border',
        isNativeDragOver && explorerView === 'files' && !nativeDropTargetDir && 'bg-border'
      )}
      ref={fileDropOwnerRef}
      viewportRef={scrollRef}
      viewportTabIndex={-1}
      viewportClassName="h-full min-h-0 py-2"
      viewportProps={
        {
          // Radix's viewport props type omits arbitrary data attributes; the spread still reaches the DOM.
          [KEEPS_FOCUS_ATTRIBUTE]: '',
          onMouseDown: keepFocusOnBackgroundPress,
          onContextMenuCapture: handleExplorerBackgroundContextMenuCapture,
          onDoubleClick: handleExplorerBackgroundDoubleClick
        } as React.ComponentProps<typeof ScrollArea>['viewportProps']
      }
      onWheelCapture={handleWheelCapture}
      onDragOverCapture={rootDragHandlers.onDragOverCapture}
      onDragOver={rootDragHandlers.onDragOver}
      onDragEnter={rootDragHandlers.onDragEnter}
      onDragLeave={rootDragHandlers.onDragLeave}
      onDrop={rootDragHandlers.onDrop}
      onDragEnd={() => {
        stopDragEdgeScroll()
        setDropTargetDir(null)
      }}
    >
      {treeError !== null &&
        !isLoading &&
        displayRootPath &&
        !wslHostsTurnedOff &&
        !wslHostStopped && (
          <div className="px-2 py-1 text-xs text-muted-foreground" role="status">
            {showTree && <p className="wrap-anywhere">{treeError}</p>}
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void tree.refreshDir(displayRootPath, { wakeWslDistro: true })}
            >
              {t('fileExplorer.root.retry', 'Retry')}
            </Button>
          </div>
        )}
      {showTree && startingWslDistro && (
        <FileExplorerStartingWslDistro key={startingWslDistro} distro={startingWslDistro} strip />
      )}
      {!showTree && (
        <FileExplorerTreeStatus
          isLoading={isLoading}
          error={hasError ? treeError : null}
          isEmpty={isEmptyState && !isLoading && !hasError}
          scopedToFolder={!!displayRootPath && displayRootPath !== worktreePath}
          wslHostsTurnedOff={wslHostsTurnedOff}
          stoppedWslHost={stoppedWslHost}
          startingWslDistro={startingWslDistro}
          onWslHostStarted={() => {
            if (displayRootPath) {
              void tree.refreshDir(displayRootPath)
            }
          }}
        />
      )}
      {showTree && (
        <FileExplorerVirtualRows
          displayDepthOffset={getExplorerDisplayDepth(worktreePath, displayRootPath)}
          virtualizer={virtualizer}
          inlineInputIndex={inlineInputIndex}
          rowProjection={rowProjection}
          inlineInput={inlineInput}
          handleInlineSubmit={handleInlineSubmit}
          dismissInlineInput={dismissInlineInput}
          folderStatusByRelativePath={folderStatusByRelativePath}
          statusByRelativePath={statusByRelativePath}
          ignoredByRelativePath={ignoredByRelativePath}
          expanded={rowExpandedPaths}
          canCollapseFolderSubtree
          loadingDirPaths={loadingDirPaths}
          selectedPaths={selectedPaths}
          activeFileId={activeFileId}
          flashingPath={flashingPath}
          deleteShortcutLabel={deletion.deleteShortcutLabel}
          connectionId={activeRepo?.connectionId ?? null}
          sourceWorkspaceId={tree.sourceWorkspaceId}
          dirCache={tree.dirCache}
          runtimeDownloadContext={runtimeDownloadContext}
          canOpenInOrcaBrowser={canOpenWorkspaceFileBrowserForPath}
          onClick={handleRowClick}
          onDoubleClick={handleDoubleClick}
          onViewFile={handleClick}
          onContextMenuSelect={preserveSelectionForContextMenu}
          onCopyPaths={copyPathsForNode}
          onStartNew={startNew}
          onStartRename={handleStartRename}
          onDuplicate={handleDuplicate}
          onAddFolderAsProject={handleAddFolderAsProject}
          canAddFolderAsProject={(node) => canShowAddAsProjectAction(node, activeRepo)}
          onOpenInTerminal={handleOpenInTerminal}
          onRequestDelete={handleContextMenuDelete}
          onCollapseFolderSubtree={handleCollapseFolderSubtree}
          onFindInFolder={handleFindInFolder}
          onMoveDrop={handleMoveDrop}
          onDragTargetChange={setDropTargetDir}
          onDragSourceChange={setDragSourcePath}
          onDragExpandDir={handleDragExpandDir}
          onNativeDragTargetChange={setNativeDropTargetDir}
          onNativeDragExpandDir={handleNativeDragExpandDir}
          dropTargetDir={dropTargetDir}
          dragSourcePath={dragSourcePath}
          nativeDropTargetDir={nativeDropTargetDir}
        />
      )}
    </ScrollArea>
  )
}
