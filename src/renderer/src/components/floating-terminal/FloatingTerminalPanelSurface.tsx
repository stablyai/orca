import { TabGroupSplitNodeTree } from '@/components/tab-group/TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from '@/components/tab-group/WorkspaceTabDragLayer'
import { WorkspacePaneOverlayLayers } from '@/components/terminal/workbench/WorkspacePaneOverlayLayers'
import { isTerminalImeInputContextRefreshing } from '@/components/terminal-pane/input/ime/terminal-ime-input-context-refresh'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { FloatingTerminalEmptyState } from './FloatingTerminalEmptyState'
import { FloatingTerminalEmptyTabBar } from './FloatingTerminalEmptyTabBar'
import { renderFloatingTerminalOrchestrationCard } from './orchestration/FloatingTerminalOrchestrationCard'
import { FloatingTerminalOrchestrationDialog } from './orchestration/FloatingTerminalOrchestrationDialog'
import { FloatingTerminalResizeHandles } from './geometry/FloatingTerminalResizeHandles'
import { FloatingTerminalWindowControls } from './FloatingTerminalWindowControls'
import type { useFloatingTerminalPanelController } from './use-floating-terminal-panel-controller'
import type { Translate } from '@/i18n/use-translate'

const NO_ACTIVITY_TERMINAL_PORTALS: [] = []
// The w-16 grab area plus up to three icon-xs window controls.
const WINDOW_CONTROLS_WIDTH = 160

export function renderFloatingTerminalPanelSurface(
  {
    open,
    onOpenChange,
    bounds,
    maximized,
    stagedBoundsRef,
    setPanelNode,
    commitUserBounds,
    reportFloatingFocusFromTarget,
    handleShortcutSurfaceKeyDown,
    handleDragStart,
    handleDragMove,
    handleDragEnd,
    handleTitlebarDoubleClick,
    surface,
    activeTabType,
    createFloatingTerminalTab,
    createFloatingBrowserTab,
    createFloatingMarkdownTab,
    createFloatingFileExplorerTab,
    openFloatingMarkdownTab,
    toggleMaximized,
    managedBrowserCreationEnabled,
    cwd,
    panelViewportSettled,
    focusPanelForShortcuts,
    newTerminalShortcut,
    newBrowserShortcut,
    newMarkdownShortcut,
    openMarkdownShortcut,
    closeShortcut,
    showOrchestrationSetup,
    dismissOrchestrationSetup,
    setOrchestrationDialogOpen,
    previewUserBounds,
    orchestrationDialogOpen,
    refreshOrchestrationSetupVisibility
  }: ReturnType<typeof useFloatingTerminalPanelController>,
  t?: Translate,
  needsGuestPaint = false
): React.JSX.Element {
  return (
    // Stay above notifications but below modals; separate shadow and border shells to keep rounded corners clean.
    <div
      ref={setPanelNode}
      data-floating-terminal-panel
      aria-hidden={!open}
      inert={!open}
      tabIndex={-1}
      className={`fixed z-[45] flex min-h-[280px] min-w-[420px] rounded-lg bg-transparent text-card-foreground shadow-[0_4px_12px_rgba(0,0,0,0.16),0_24px_64px_rgba(0,0,0,0.32)] outline-none dark:shadow-[0_8px_20px_rgba(0,0,0,0.35),0_28px_72px_rgba(0,0,0,0.58)] ${open ? 'opacity-100' : needsGuestPaint ? 'pointer-events-none opacity-0' : 'invisible pointer-events-none opacity-0'}`}
      style={{
        visibility: open || needsGuestPaint ? 'visible' : 'hidden',
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height
      }}
      onMouseUp={(event) => {
        if (maximized || !stagedBoundsRef.current) {
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        commitUserBounds({
          ...stagedBoundsRef.current,
          width: rect.width,
          height: rect.height
        })
      }}
      onFocusCapture={(event) => reportFloatingFocusFromTarget(event.target)}
      onBlurCapture={(event) => {
        // Preserve shortcut ownership across macOS IME’s synchronous blur until refocus/skip settles it.
        if (!isTerminalImeInputContextRefreshing(event.target)) {
          reportFloatingFocusFromTarget(event.relatedTarget)
        }
      }}
      onKeyDownCapture={handleShortcutSurfaceKeyDown}
    >
      {/* Share one drag context between the strip and body so tabs can reorder or split. */}
      <WorkspaceTabDragLayer worktreeId={FLOATING_TERMINAL_WORKTREE_ID} enabled={open}>
        {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
          <div
            ref={setDragRootNode}
            className="relative flex h-full w-full min-h-0 flex-col overflow-hidden rounded-lg border border-floating-border bg-card [--app-canvas:var(--bg-titlebar,var(--tab-bar,var(--card)))] [--tab-dock-base:var(--card)]"
            onPointerDown={handleDragStart}
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
            onDoubleClick={handleTitlebarDoubleClick}
          >
            {surface.kind === 'empty' && (
              <div
                className="flex h-(--app-header-height) shrink-0 cursor-grab items-stretch bg-app-canvas active:cursor-grabbing"
                style={{ paddingRight: WINDOW_CONTROLS_WIDTH }}
                data-floating-terminal-drag-handle
              >
                {/* Like the group strips, mount the strip only while the panel shows. */}
                {open ? <FloatingTerminalEmptyTabBar /> : null}
              </div>
            )}
            <div
              className={`absolute top-0 z-10 flex h-(--app-header-height) items-center ${maximized ? 'right-0' : 'right-1'}`}
              data-floating-terminal-shortcut-surface
            >
              <div
                className="h-full w-16 shrink-0 cursor-grab select-none active:cursor-grabbing"
                data-floating-terminal-drag-handle
                aria-hidden
              />
              <FloatingTerminalWindowControls
                maximized={maximized}
                onToggleMaximized={toggleMaximized}
                onMinimize={() => onOpenChange(false)}
              />
            </div>

            <div
              className="relative min-h-0 flex-1 overflow-hidden bg-app-canvas"
              data-contextual-tour-target={
                surface.kind === 'workspace' ? 'floating-workspace-surface' : undefined
              }
            >
              {/* Unresolvable stale tabs need the empty-state actions instead of a blank body. */}
              {surface.kind === 'workspace' ? (
                // The tree needs a flex host owning its rect; reserve a 4px east resize lane when unmaximized so xterm's scrollbar stays uncovered.
                <div
                  className={`absolute inset-y-0 left-0 flex ${maximized ? 'right-0' : 'right-1'}`}
                  data-floating-workspace-surface-frame
                >
                  <TabGroupSplitNodeTree
                    layout={surface.layout}
                    worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
                    focusedGroupId={surface.focusedGroupId}
                    isWorktreeActive={open}
                    isTabDragActive={isTabDragActive}
                    hoveredTabInsertion={hoveredTabInsertion}
                    reservedTopRightWidth={WINDOW_CONTROLS_WIDTH}
                    // Floating scratch Markdown is local context rather than a repository review surface.
                    markdownAnnotationsEnabled={false}
                  />
                  {/* Wait for viewport settling before fitting terminals; a post-maximize fit can damage live TUI scrollback. */}
                  <WorkspacePaneOverlayLayers
                    worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
                    worktreePath={cwd && panelViewportSettled ? cwd : ''}
                    isVisible={open}
                    shouldMeasureHiddenWorktree={false}
                    shouldColdParkTerminalPanes={false}
                    isForceParked={false}
                    activityTerminalPortals={NO_ACTIVITY_TERMINAL_PORTALS}
                    backgroundMountTabIds={null}
                    activationDeferredMountTabIds={null}
                    mountRetainedBrowserOverlay={true}
                    mountEmulatorOverlay={true}
                    // Why: the active workspace's listener owns the chord while the panel overlays it.
                    ownsNativeChatToggleShortcut={false}
                  />
                </div>
              ) : (
                <FloatingTerminalEmptyState
                  onNewTerminal={() => createFloatingTerminalTab()}
                  onNewMarkdown={createFloatingMarkdownTab}
                  onOpenMarkdown={() => openFloatingMarkdownTab()}
                  onNewFileExplorer={() => createFloatingFileExplorerTab()}
                  onNewBrowser={createFloatingBrowserTab}
                  showNewBrowser={managedBrowserCreationEnabled}
                  onClose={() => onOpenChange(false)}
                  onFocusPanel={focusPanelForShortcuts}
                  newTerminalShortcut={newTerminalShortcut}
                  newBrowserShortcut={newBrowserShortcut}
                  newMarkdownShortcut={newMarkdownShortcut}
                  openMarkdownShortcut={openMarkdownShortcut}
                  closeShortcut={closeShortcut}
                />
              )}
            </div>
          </div>
        )}
      </WorkspaceTabDragLayer>
      {renderFloatingTerminalOrchestrationCard(
        {
          visible: showOrchestrationSetup && activeTabType === 'terminal',
          onDismiss: dismissOrchestrationSetup,
          onEnable: () => setOrchestrationDialogOpen(true)
        },
        t
      )}
      {!maximized && (
        <FloatingTerminalResizeHandles
          bounds={bounds}
          onPreviewBounds={previewUserBounds}
          onCommitBounds={commitUserBounds}
        />
      )}
      <FloatingTerminalOrchestrationDialog
        open={orchestrationDialogOpen}
        onOpenChange={setOrchestrationDialogOpen}
        onSetupStateChange={() => void refreshOrchestrationSetupVisibility()}
      />
    </div>
  )
}
