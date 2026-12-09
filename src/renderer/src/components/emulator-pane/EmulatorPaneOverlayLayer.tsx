import { memo, useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import EmulatorPane from './EmulatorPane'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'
import { useTabGroupOverlayFrame } from '../tab-group/retained-pane/use-tab-group-overlay-frame'
import { PaneCard } from '../tab-group/panel/PaneCard'
import { tabInOverlayScope, type OverlayGroupScope } from '../overlay-group-scope'
import { floatingGroupIdOf } from '../../../../shared/floating-tab-group'

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

type SimulatorOverlaySlotProps = {
  tab: Tab
  groupId: string | undefined
  isActive: boolean
  unfocusedSplitGroup: boolean
  onFocusOwningGroup: ((groupId: string) => void) | undefined
}

const SimulatorOverlaySlot = memo(function SimulatorOverlaySlot({
  tab,
  groupId,
  isActive,
  unfocusedSplitGroup,
  onFocusOwningGroup
}: SimulatorOverlaySlotProps): React.JSX.Element {
  const paneFrame = useTabGroupOverlayFrame(tab.worktreeId)
  const anchorName = groupId !== undefined ? tabGroupBodyAnchorName(groupId) : undefined
  const style: React.CSSProperties = useMemo(
    () =>
      anchorName
        ? {
            position: 'absolute',
            positionAnchor: anchorName,
            top: `anchor(${anchorName} top)`,
            left: `anchor(${anchorName} left)`,
            width: `anchor-size(${anchorName} width)`,
            height: `anchor-size(${anchorName} height)`,
            zIndex: isActive ? 2 : 1,
            visibility: isActive ? 'visible' : 'hidden',
            pointerEvents: isActive ? 'auto' : 'none'
          }
        : { display: 'none' },
    [anchorName, isActive]
  )

  return (
    <div
      style={style}
      className="orca-emulator-overlay-slot flex min-h-0 min-w-0 flex-col overflow-hidden"
      data-unfocused-split-group={unfocusedSplitGroup ? '' : undefined}
      {...paneFrame}
      onPointerDownCapture={() => {
        if (groupId && onFocusOwningGroup) {
          onFocusOwningGroup(groupId)
        }
      }}
    >
      <PaneCard surfaceClassName="bg-background">
        <EmulatorPane tab={tab} worktreeId={tab.worktreeId} isActive={isActive} />
      </PaneCard>
    </div>
  )
})

const EmulatorPaneOverlayLayer = memo(function EmulatorPaneOverlayLayer({
  worktreeId,
  isWorktreeActive,
  groupScope
}: {
  worktreeId: string
  isWorktreeActive: boolean
  groupScope?: OverlayGroupScope
}): React.JSX.Element {
  const { unifiedTabs, groups, focusedGroupId } = useAppStore(
    useShallow((state) => ({
      unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
      focusedGroupId: state.activeGroupIdByWorktree[worktreeId]
    }))
  )
  const focusGroup = useAppStore((state) => state.focusGroup)
  const focusOwningGroup = useCallback(
    (groupId: string) => focusGroup(worktreeId, groupId),
    [focusGroup, worktreeId]
  )

  const groupActiveTabById = useMemo(() => {
    const lookup: Record<string, string | null | undefined> = {}
    for (const group of groups) {
      lookup[group.id] = group.activeTabId
    }
    return lookup
  }, [groups])

  const floatingGroupId = floatingGroupIdOf(groups)
  const simulatorTabs = useMemo(
    () =>
      unifiedTabs.filter(
        (t) =>
          t.contentType === 'simulator' && tabInOverlayScope(t.groupId, floatingGroupId, groupScope)
      ),
    [floatingGroupId, groupScope, unifiedTabs]
  )
  const hasSplitGroups =
    groupScope !== 'floating' && groups.filter((group) => group.floating !== true).length > 1

  return (
    <>
      {simulatorTabs.map((tab) => {
        const isActiveInGroup = groupActiveTabById[tab.groupId] === tab.id
        const isActive = Boolean(isWorktreeActive && isActiveInGroup)
        return (
          <SimulatorOverlaySlot
            key={tab.id}
            tab={tab}
            groupId={tab.groupId}
            isActive={isActive}
            unfocusedSplitGroup={hasSplitGroups && tab.groupId !== focusedGroupId}
            onFocusOwningGroup={focusOwningGroup}
          />
        )
      })}
    </>
  )
})

export default EmulatorPaneOverlayLayer
