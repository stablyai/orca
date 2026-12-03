import { memo, Suspense, useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'

const LazyHotelPane = lazy(() => import('./HotelPane'))

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

const HotelOverlaySlot = memo(function HotelOverlaySlot({
  groupId,
  onFocusOwningGroup
}: {
  groupId: string
  onFocusOwningGroup: (groupId: string) => void
}): React.JSX.Element {
  const anchorName = tabGroupBodyAnchorName(groupId)
  const style: React.CSSProperties = useMemo(
    () => ({
      position: 'absolute',
      positionAnchor: anchorName,
      top: `anchor(${anchorName} top)`,
      left: `anchor(${anchorName} left)`,
      width: `anchor-size(${anchorName} width)`,
      height: `anchor-size(${anchorName} height)`,
      zIndex: 2
    }),
    [anchorName]
  )
  return (
    <div
      style={style}
      className="orca-hotel-overlay-slot min-h-0 min-w-0 overflow-hidden"
      onPointerDownCapture={() => onFocusOwningGroup(groupId)}
    >
      <Suspense fallback={null}>
        <LazyHotelPane isActive />
      </Suspense>
    </div>
  )
})

/** Draws a workspace's Hotel tab over its group body; the office mounts only while it is showing. */
const HotelPaneOverlayLayer = memo(function HotelPaneOverlayLayer({
  worktreeId,
  isWorktreeActive
}: {
  worktreeId: string
  isWorktreeActive: boolean
}): React.JSX.Element | null {
  const { unifiedTabs, groups } = useAppStore(
    useShallow((state) => ({
      unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS
    }))
  )
  const focusGroup = useAppStore((state) => state.focusGroup)
  const focusOwningGroup = useCallback(
    (groupId: string) => focusGroup(worktreeId, groupId),
    [focusGroup, worktreeId]
  )
  if (!isWorktreeActive) {
    return null
  }
  const activeByGroup = new Map(groups.map((group) => [group.id, group.activeTabId]))
  const showing = unifiedTabs.filter(
    (tab) => tab.contentType === 'hotel' && activeByGroup.get(tab.groupId) === tab.id
  )
  return (
    <>
      {showing.map((tab) => (
        <HotelOverlaySlot
          key={tab.id}
          groupId={tab.groupId}
          onFocusOwningGroup={focusOwningGroup}
        />
      ))}
    </>
  )
})

export default HotelPaneOverlayLayer
