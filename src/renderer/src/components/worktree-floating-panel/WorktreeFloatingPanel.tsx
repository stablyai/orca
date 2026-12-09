import { useEffect, useMemo, useRef, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { TabGroupSplitNodeTree } from '../tab-group/TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from '../tab-group/WorkspaceTabDragLayer'
import { WorkspacePaneOverlayLayers } from '../terminal/workbench/WorkspacePaneOverlayLayers'
import { FloatingTerminalResizeHandles } from '../floating-terminal/geometry/FloatingTerminalResizeHandles'
import { createFloatingTerminalPanelDragActions } from '../floating-terminal/geometry/floating-terminal-panel-drag-actions'
import { useSettledPanelViewport } from '../floating-terminal/geometry/use-settled-panel-viewport'
import { useWorktreeFloatingPanelFocus } from './use-worktree-floating-panel-focus'
import { useWorktreeFloatingPanelGeometry } from './use-worktree-floating-panel-geometry'
import { persistWorktreeFloatingPanelViewState } from './worktree-floating-panel-view-state'
import { WorktreeFloatingPanelControls } from './WorktreeFloatingPanelControls'
import { dockableWorktreeFloatingTabId } from '@/store/slices/tabs/tabs-floating-panel-actions'

// Grab lane plus the panel's two controls, drawn over the group's tab strip.
const PANEL_CONTROLS_WIDTH = 132

type OverlayPassThrough = Pick<
  ComponentProps<typeof WorkspacePaneOverlayLayers>,
  | 'shouldColdParkTerminalPanes'
  | 'isForceParked'
  | 'activityTerminalPortals'
  | 'backgroundMountTabIds'
  | 'activationDeferredMountTabIds'
>

/** One workspace's floating tab group, drawn over the workspace in its own movable panel. */
export function WorktreeFloatingPanel({
  worktreeId,
  worktreePath,
  floatingGroupId,
  isWorktreeVisible,
  ...overlay
}: {
  worktreeId: string
  worktreePath: string
  floatingGroupId: string
  isWorktreeVisible: boolean
} & OverlayPassThrough): React.JSX.Element {
  const open = useAppStore(
    (state) => state.worktreeFloatingPanelOpenByWorktree[worktreeId] === true
  )
  const setOpen = useAppStore((state) => state.setWorktreeFloatingPanelOpen)
  const moveTabToSplit = useAppStore((state) => state.moveWorktreeFloatingTabToSplit)
  const canMoveToSplit = useAppStore(
    (state) => dockableWorktreeFloatingTabId(state, worktreeId) !== null
  )
  const visible = isWorktreeVisible && open
  const panelRef = useRef<HTMLDivElement | null>(null)
  const geometry = useWorktreeFloatingPanelGeometry(worktreeId)
  const panelViewportSettled = useSettledPanelViewport()
  const layout = useMemo<TabGroupLayoutNode>(
    () => ({ type: 'leaf', groupId: floatingGroupId }),
    [floatingGroupId]
  )
  useWorktreeFloatingPanelFocus({ panelRef, worktreeId, open, isWorktreeVisible })

  useEffect(() => {
    persistWorktreeFloatingPanelViewState(worktreeId, { open })
  }, [open, worktreeId])

  const drag = createFloatingTerminalPanelDragActions({
    maximized: false,
    dragRef: geometry.dragRef,
    bounds: geometry.bounds,
    focusPanelForShortcuts: () => panelRef.current?.focus({ preventScroll: true }),
    previewUserBounds: geometry.previewUserBounds,
    commitUserBounds: geometry.commitUserBounds,
    // Why: the panel's maximize moves its tab into the workspace layout, so the titlebar double-click does too.
    toggleMaximized: () => moveTabToSplit(worktreeId)
  })

  return createPortal(
    // Above the workspace and below the floating workspace (z-[45]); kept mounted while hidden so
    // its panes keep their anchors and park like any hidden pane.
    <div
      ref={panelRef}
      data-worktree-floating-panel={worktreeId}
      // Non-modal: the workspace behind stays usable, so a named region, not a dialog.
      role="region"
      aria-label={translate('components.worktreeFloatingPanel.label', 'Workspace floating panel')}
      aria-hidden={!visible}
      inert={!visible}
      tabIndex={-1}
      className={`fixed z-[44] flex min-h-[280px] min-w-[420px] rounded-lg bg-transparent text-card-foreground shadow-[0_4px_12px_rgba(0,0,0,0.16),0_24px_64px_rgba(0,0,0,0.32)] outline-none dark:shadow-[0_8px_20px_rgba(0,0,0,0.35),0_28px_72px_rgba(0,0,0,0.58)] ${visible ? 'opacity-100' : 'invisible pointer-events-none opacity-0'}`}
      style={{
        left: geometry.bounds.left,
        top: geometry.bounds.top,
        width: geometry.bounds.width,
        height: geometry.bounds.height
      }}
    >
      <WorkspaceTabDragLayer worktreeId={worktreeId} enabled={visible}>
        {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
          <div
            ref={setDragRootNode}
            className="relative flex h-full w-full min-h-0 flex-col overflow-hidden rounded-lg border border-floating-border bg-card [--app-canvas:var(--bg-titlebar,var(--tab-bar,var(--card)))] [--tab-dock-base:var(--card)]"
            onPointerDown={drag.handleDragStart}
            onPointerMove={drag.handleDragMove}
            onPointerUp={drag.handleDragEnd}
            onPointerCancel={drag.handleDragEnd}
            onDoubleClick={drag.handleTitlebarDoubleClick}
          >
            <div className="absolute top-0 right-1 z-10 flex h-(--app-header-height) items-center">
              <div
                className="h-full w-16 shrink-0 cursor-grab select-none active:cursor-grabbing"
                data-floating-terminal-drag-handle
                aria-hidden
              />
              <WorktreeFloatingPanelControls
                canMoveToSplit={canMoveToSplit}
                onMoveToSplit={() => moveTabToSplit(worktreeId)}
                onMinimize={() => setOpen(worktreeId, false)}
              />
            </div>
            <div className="relative min-h-0 flex-1 overflow-hidden bg-app-canvas">
              {/* The tree needs a flex host owning its rect; the 4px east lane keeps xterm's scrollbar clear of the resize handle. */}
              <div className="absolute inset-y-0 left-0 right-1 flex">
                <TabGroupSplitNodeTree
                  layout={layout}
                  worktreeId={worktreeId}
                  focusedGroupId={floatingGroupId}
                  isWorktreeActive={visible}
                  isTabDragActive={isTabDragActive}
                  hoveredTabInsertion={hoveredTabInsertion}
                  reservedTopRightWidth={PANEL_CONTROLS_WIDTH}
                />
                {/* Wait for viewport settling before fitting terminals, as the floating workspace does. */}
                <WorkspacePaneOverlayLayers
                  {...overlay}
                  worktreeId={worktreeId}
                  worktreePath={panelViewportSettled ? worktreePath : ''}
                  isVisible={visible}
                  shouldMeasureHiddenWorktree={false}
                  mountRetainedBrowserOverlay={true}
                  mountEmulatorOverlay={true}
                  // Why: the main layout's listener owns the chord while the panel overlays it.
                  ownsNativeChatToggleShortcut={false}
                  groupScope="floating"
                />
              </div>
            </div>
          </div>
        )}
      </WorkspaceTabDragLayer>
      <FloatingTerminalResizeHandles
        bounds={geometry.bounds}
        onPreviewBounds={geometry.previewUserBounds}
        onCommitBounds={geometry.commitUserBounds}
      />
    </div>,
    document.body
  )
}
