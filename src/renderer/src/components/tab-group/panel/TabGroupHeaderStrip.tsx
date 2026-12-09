import { useAppStore } from '../../../store/index'
import { cn } from '@/lib/class-names'
import { TabGroupStripActions } from './TabGroupStripActions'
import { TabGroupTabBar } from './TabGroupTabBar'
import { useTabGroupWorkspaceModel } from '../workspace-model/useTabGroupWorkspaceModel'
import type { HoveredTabInsertion } from '../drag/tab-insertion'
import { holdTabStripPointerGestureForPress } from '../../tab-bar/strip/tab-strip-pointer-gesture'

type TabGroupHeaderStripProps = {
  groupId: string
  worktreeId: string
  isFocused: boolean
  hasSplitGroups: boolean
  isTopEdge?: boolean
  isShellTopStrip?: boolean
  /** Overrides the right titlebar reserve for hosts that draw their own window chrome. */
  reservedRightWidth?: number
  reserveClosedExplorerToggleSpace: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  /** Tabs draw in the group's side panel; this strip keeps only its actions. */
  usesSidePanel: boolean
}

/** Visible tab-group strip; unmounted while the workspace is hidden so background title batches do zero strip work. */

const RIGHT_TITLEBAR_SPACER_STYLE: React.CSSProperties & { WebkitAppRegion: string } = {
  width: 'calc(40px + var(--window-controls-width, 0px))',
  WebkitAppRegion: 'no-drag'
}
export function TabGroupHeaderStrip({
  groupId,
  worktreeId,
  isFocused,
  hasSplitGroups,
  isTopEdge = true,
  isShellTopStrip = false,
  reservedRightWidth,
  reserveClosedExplorerToggleSpace,
  reserveCollapsedSidebarHeaderSpace,
  hoveredTabInsertion,
  usesSidePanel
}: TabGroupHeaderStripProps): React.JSX.Element {
  const rightSidebarOpen = useAppStore((state) => state.rightSidebarOpen)
  const sidebarOpen = useAppStore((state) => state.sidebarOpen)
  const reserveRightTitlebarSpace = reserveClosedExplorerToggleSpace && !rightSidebarOpen
  const model = useTabGroupWorkspaceModel({ groupId, worktreeId })

  return (
    <div
      className={cn(
        'flex shrink-0 items-stretch border-b border-sidebar-border',
        isTopEdge ? 'h-(--app-header-height)' : 'h-(--split-tab-strip-height)',
        usesSidePanel && 'col-span-2'
      )}
      data-tab-group-strip-id={groupId}
      data-shell-top-strip={isShellTopStrip ? '' : undefined}
      data-worktree-id={worktreeId}
      onPointerDownCapture={holdTabStripPointerGestureForPress}
    >
      {/* Why: app regions apply in DOM order, ignoring z-index, so the floating header's drag area and no-drag
          buttons only survive when this strip's drag surface starts after the spacer. */}
      {reserveCollapsedSidebarHeaderSpace && !sidebarOpen ? (
        <div
          className="shrink-0"
          style={{
            width: 'var(--collapsed-sidebar-header-width)'
          }}
        />
      ) : null}
      <div
        className="flex min-w-0 flex-1 items-stretch pr-1"
        data-terminal-focus-release-surface="true"
      >
        {/* Why: the tab-strip container excludes reserved spacers, so width rules see only shared room. */}
        <div className="@container/tab-strip group/tab-strip-row flex h-pill min-w-0 flex-1 items-stretch self-center">
          <div className="min-w-10 flex-1 h-full">
            {usesSidePanel ? null : (
              <TabGroupTabBar
                model={model}
                groupId={groupId}
                worktreeId={worktreeId}
                isFocused={isFocused}
                hasSplitGroups={hasSplitGroups}
                hoveredTabInsertion={hoveredTabInsertion}
              />
            )}
          </div>
          {/* Why: preserve a window-drag handle in narrow strips without clipping controls. */}
          {reserveRightTitlebarSpace ? (
            <div className="workspace-tab-drag-handle w-10 min-w-0 @max-[203px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[243px]/tab-strip:hidden" />
          ) : null}
          <TabGroupStripActions
            worktreeId={worktreeId}
            groupId={groupId}
            isFocused={isFocused}
            hasSplitGroups={hasSplitGroups}
            onCloseGroup={model.commands.closeGroup}
          />
        </div>
        {/* Why: this no-drag spacer keeps right-sidebar or host window controls clickable. */}
        {reservedRightWidth !== undefined ? (
          <div
            className="shrink-0"
            style={{ ...RIGHT_TITLEBAR_SPACER_STYLE, width: reservedRightWidth }}
          />
        ) : reserveRightTitlebarSpace ? (
          <div className="shrink-0" style={RIGHT_TITLEBAR_SPACER_STYLE} />
        ) : null}
      </div>
    </div>
  )
}
