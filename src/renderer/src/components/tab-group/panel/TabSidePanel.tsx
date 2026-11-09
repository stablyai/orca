import { useEffect, useState } from 'react'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { useAppStore } from '../../../store'
import { TAB_STRIP_ORIENTATION } from '../../tab-bar/strip/tab-strip-orientation'
import { holdTabStripPointerGestureForPress } from '../../tab-bar/strip/tab-strip-pointer-gesture'
import { useTabGroupWorkspaceModel } from '../workspace-model/useTabGroupWorkspaceModel'
import type { HoveredTabInsertion } from '../drag/tab-insertion'
import { TabGroupTabBar } from './TabGroupTabBar'
import {
  clampTabSidePanelWidth,
  computeMaxTabSidePanelWidth,
  TAB_SIDE_PANEL_MIN_WIDTH
} from '../../../../../shared/workspace-layout/tab-groups/tab-side-panel-width'

type TabSidePanelTabsProps = {
  groupId: string
  worktreeId: string
  isFocused: boolean
  hasSplitGroups: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}

function TabSidePanelTabs(props: TabSidePanelTabsProps): React.JSX.Element {
  const model = useTabGroupWorkspaceModel({
    groupId: props.groupId,
    worktreeId: props.worktreeId
  })
  return <TabGroupTabBar {...props} model={model} orientation={TAB_STRIP_ORIENTATION.vertical} />
}

/** Vertical tab strip right of a group's body, resized from its left edge. */
export function TabSidePanel({
  showTabs,
  ...tabsProps
}: TabSidePanelTabsProps & {
  /** Off while the workspace is hidden: the panel keeps its width so body anchors stay exact. */
  showTabs: boolean
}): React.JSX.Element {
  const storedWidth = useAppStore((state) => state.tabSidePanelWidth)
  const setTabSidePanelWidth = useAppStore((state) => state.setTabSidePanelWidth)
  const [groupWidth, setGroupWidth] = useState<number | null>(null)
  const { containerRef, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: true,
    width: clampTabSidePanelWidth(storedWidth, groupWidth ?? undefined),
    minWidth: TAB_SIDE_PANEL_MIN_WIDTH,
    maxWidth: computeMaxTabSidePanelWidth(groupWidth ?? 0),
    deltaSign: -1,
    setWidth: setTabSidePanelWidth
  })

  useEffect(() => {
    const group = containerRef.current?.parentElement
    if (!group) {
      return
    }
    const updateGroupWidth = (): void => setGroupWidth(group.clientWidth)
    updateGroupWidth()
    const observer = new ResizeObserver(updateGroupWidth)
    observer.observe(group)
    return () => observer.disconnect()
  }, [containerRef])

  return (
    <div
      ref={containerRef}
      className="relative min-h-0 border-l border-sidebar-border"
      data-tab-side-panel=""
      data-tab-side-panel-group-id={tabsProps.groupId}
      data-tab-strip-orientation={TAB_STRIP_ORIENTATION.vertical}
      data-worktree-id={tabsProps.worktreeId}
      onPointerDownCapture={holdTabStripPointerGestureForPress}
    >
      {showTabs ? <TabSidePanelTabs {...tabsProps} /> : null}
      <div
        className="absolute top-0 left-0 z-30 h-full w-1 cursor-col-resize transition-colors hover:bg-ring/20 active:bg-ring/30"
        onMouseDown={onResizeStart}
      />
    </div>
  )
}
