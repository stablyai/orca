import { memo, useCallback, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import EmulatorPane from './EmulatorPane'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'
import { useCoveredByStartPage } from '@/lib/workspace/creation/use-start-page-group'
import { useTabGroupOverlayFrame } from '../tab-group/retained-pane/use-tab-group-overlay-frame'
import { PaneCard } from '../tab-group/panel/PaneCard'
import { appStoreActions } from '@/store/actions'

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
  const isUncovered = !useCoveredByStartPage(groupId) && isActive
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
            visibility: isUncovered ? 'visible' : 'hidden',
            pointerEvents: isUncovered ? 'auto' : 'none'
          }
        : { display: 'none' },
    [anchorName, isActive, isUncovered]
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
  isWorktreeActive
}: {
  worktreeId: string
  isWorktreeActive: boolean
}): React.JSX.Element {
  const { unifiedTabs, groups, focusedGroupId } = useAppStoreFields(
    ['unifiedTabsByWorktree', 'groupsByWorktree', 'activeGroupIdByWorktree'],
    useShallow((state) => ({
      unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
      focusedGroupId: state.activeGroupIdByWorktree[worktreeId]
    }))
  )
  const focusGroup = appStoreActions.focusGroup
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

  const simulatorTabs = useMemo(
    () => unifiedTabs.filter((t) => t.contentType === 'simulator'),
    [unifiedTabs]
  )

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
            unfocusedSplitGroup={groups.length > 1 && tab.groupId !== focusedGroupId}
            onFocusOwningGroup={focusOwningGroup}
          />
        )
      })}
    </>
  )
})

export default EmulatorPaneOverlayLayer
