import type React from 'react'
import { getExplorerDisplayDepth } from '../navigation/file-explorer-display-root'
import { Button } from '@/components/ui/button'
import { dirname, getRelativePathInsideRoot } from '@/lib/path'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { keepPaneFocusBackgroundPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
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
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { wslBridgeOfflineRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { useFileExplorerShownReadError } from './use-file-explorer-shown-read-error'
import type { WslHostUnavailableReason } from '../../../../runtime/hosts/wsl/wsl-host-availability'
import type { WslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'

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
  const rootCache = displayRootPath ? tree.shownDirCache[displayRootPath] : undefined
  const { selectedPaths, preserveSelectionForContextMenu, copyPathsForNode } = selection
  const {
    scrollRef,
    runtimeDownloadContext,
    statusByRelativePath,
    folderStatusByRelativePath,
    deletion,
    dragDrop,
    inlineInputState,
    inlineInputIndex,
    rowScrolling,
    handlers,
    nodeCommands,
    fileDropOwnerRef
  } = paneState
  const { inlineInput, startNew, dismissInlineInput, handleInlineSubmit } = inlineInputState
  const { virtualizer, flashingPath } = rowScrolling
  const { handleClick } = handlers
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
    handleRowDoubleClick,
    handleCollapseFolderSubtree,
    handleFindInFolder,
    handleAddFolderAsProject,
    handleOpenInTerminal
  } = nodeCommands

  // Keep the root mounted in loading/error/empty states so it can always own OS file drops.
  const isEmptyState = visibleRowCount === 0 && !inlineInput
  const isRootLoading = !rootCache || (!!displayRootPath && loadingDirPaths.has(displayRootPath))
  const isLoading = isEmptyState && isRootLoading
  const shownReadError = useFileExplorerShownReadError()
  const readError = displayRootPath ? (rootCache?.error ?? null) : rootError
  const treeError = shownReadError(readError)
  // Retry cannot succeed while the project is offline; its workspace's strip has the way out.
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const projectOffline = bridgeOffline && wslBridgeOfflineRefusal(readError) !== null
  const hasError = isEmptyState && !isLoading && treeError !== null
  const showTree = !isEmptyState
  const manualPages = Array.from(rowProjection.pageEnds, ([dir, end]) =>
    end === -1 && !loadingDirPaths.has(dir) && tree.shownDirCache[dir]?.error === undefined
      ? dir
      : null
  ).filter((dir) => dir !== null)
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
      scrollbarClassName="w-2"
      viewportTabIndex={-1}
      viewportClassName="h-full min-h-0"
      onDragOverCapture={rootDragHandlers.onDragOverCapture}
      onDragLeaveCapture={rootDragHandlers.onDragLeaveCapture}
      onDragOver={rootDragHandlers.onDragOver}
      onDragEnter={rootDragHandlers.onDragEnter}
      onDragLeave={rootDragHandlers.onDragLeave}
      onDrop={rootDragHandlers.onDrop}
      onDragEnd={() => {
        stopDragEdgeScroll()
        setDropTargetDir(null)
      }}
      viewportProps={{
        // A read error's text stays selectable, so its presses are left alone.
        ...(treeError === null ? keepPaneFocusBackgroundPressProps : {}),
        onContextMenuCapture: handleExplorerBackgroundContextMenuCapture,
        onDoubleClick: handleExplorerBackgroundDoubleClick
      }}
    >
      {treeError !== null &&
        !isLoading &&
        displayRootPath &&
        !wslHostsTurnedOff &&
        !wslHostStopped &&
        (showTree || !projectOffline) && (
          <div className="px-2 py-1 text-xs text-muted-foreground" role="status">
            {showTree && <p className="wrap-anywhere">{treeError}</p>}
            {projectOffline ? null : (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void tree.refreshDir(displayRootPath, { wakeWslDistro: true })}
              >
                {t('fileExplorer.root.retry', 'Retry')}
              </Button>
            )}
          </div>
        )}
      {showTree && startingWslDistro && (
        <FileExplorerStartingWslDistro key={startingWslDistro} distro={startingWslDistro} strip />
      )}
      {!showTree && manualPages.length === 0 && (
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
          dirCache={tree.shownDirCache}
          runtimeDownloadContext={runtimeDownloadContext}
          onClick={handleRowClick}
          onDoubleClick={handleRowDoubleClick}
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
      {manualPages.map((dir) => (
        <Button
          key={dir}
          variant="ghost"
          size="xs"
          className="max-w-full"
          onClick={() => void tree.loadMoreDir(dir)}
        >
          <span className="truncate">
            {dir === displayRootPath
              ? t('fileExplorer.loadMore', 'Load more files')
              : t('fileExplorer.loadMoreIn', 'Load more in {{folder}}', {
                  folder: getRelativePathInsideRoot(dir, displayRootPath) ?? dir
                })}
          </span>
        </Button>
      ))}
    </ScrollArea>
  )
}
