import { memo, useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '../../../store/index'
import {
  findActivityTerminalPortal,
  type ActivityTerminalPortalTarget
} from '../../activity/terminal-portal/activity-terminal-portal'
import type { HiddenTerminalPrewarm } from '../controller/terminal-pane-types'
import {
  shouldMountBackgroundWorktreeTab,
  withUnadmittedMountTabIds
} from '../../terminal/workspace-mounting/background-terminal-worktree-mount'
import { useNativeChatToggleShortcut } from '../../native-chat/pane/routing/use-native-chat-toggle-shortcut'
import { RetainedPaneHost } from '../../tab-group/retained-pane/RetainedPaneHost'
import { TerminalOverlaySlot } from './TerminalOverlaySlot'
import { captureWorkspaceEmptiedReaction } from '../../../lib/workspace/tabs/close/workspace-emptied-reaction'
import { TerminalRestoringPlaceholder } from './TerminalRestoringPlaceholder'
import { useTerminalTabColdParking } from '../parking/lifecycle/use-terminal-tab-cold-parking'
import { tabInOverlayScope, type OverlayGroupScope } from '../../overlay-group-scope'
import { floatingGroupIdOf } from '../../../../../shared/floating-tab-group'

type TerminalOverlayAssignment = {
  unifiedTabId: string
  groupId: string
  isActiveInGroup: boolean
}

const EMPTY_TERMINAL_TABS: readonly TerminalTab[] = []
const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_ACTIVITY_PORTALS: ActivityTerminalPortalTarget[] = []

const TerminalPaneOverlayLayer = memo(function TerminalPaneOverlayLayer({
  worktreeId,
  worktreePath,
  isWorktreeActive,
  coldParkTerminalPanes = false,
  isForceParked = false,
  shouldMeasureHiddenWorktree = false,
  hiddenTerminalPrewarm = null,
  activityTerminalPortals = EMPTY_ACTIVITY_PORTALS,
  backgroundMountTabIds = null,
  activationDeferredMountTabIds = null,
  ownsNativeChatToggleShortcut = true,
  groupScope
}: {
  worktreeId: string
  worktreePath: string
  isWorktreeActive: boolean
  coldParkTerminalPanes?: boolean
  /** Retention-budget force-park keeps eviction-exempt tabs mounted. */
  isForceParked?: boolean
  shouldMeasureHiddenWorktree?: boolean
  /** Hover intent: lay out (and later render) group-visible terminals while hidden. */
  hiddenTerminalPrewarm?: HiddenTerminalPrewarm | null
  activityTerminalPortals?: ActivityTerminalPortalTarget[]
  /** Targeted mounts connect only these terminal tabs. */
  backgroundMountTabIds?: ReadonlySet<string> | null
  /** Activation-deferred or startup-held tabs; they have no pane, so parked watchers observe them at once. */
  activationDeferredMountTabIds?: ReadonlySet<string> | null
  /** Grant global keyboard chords to one workspace even when another overlay workspace remains visible. */
  ownsNativeChatToggleShortcut?: boolean
  /** Draw only the main layout's groups or only the floating group's; omitted draws all. */
  groupScope?: OverlayGroupScope
}): React.JSX.Element | null {
  const {
    terminalTabs: worktreeTerminalTabs,
    unifiedTabs,
    groups,
    activeGroupId
  } = useAppStore(
    useShallow((state) => ({
      terminalTabs: state.tabsByWorktree[worktreeId] ?? EMPTY_TERMINAL_TABS,
      unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
      groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
      activeGroupId: state.activeGroupIdByWorktree[worktreeId]
    }))
  )
  const focusGroup = useAppStore((state) => state.focusGroup)
  const consumeSuppressedPtyExit = useAppStore((state) => state.consumeSuppressedPtyExit)

  useNativeChatToggleShortcut(worktreeId, isWorktreeActive && ownsNativeChatToggleShortcut)

  const captureEmptiedReaction = useCallback(
    () => captureWorkspaceEmptiedReaction(worktreeId),
    [worktreeId]
  )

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

  const assignments = useMemo(() => {
    const entries = new Map<string, TerminalOverlayAssignment>()
    for (const tab of unifiedTabs) {
      if (tab.contentType !== 'terminal') {
        continue
      }
      entries.set(tab.entityId, {
        unifiedTabId: tab.id,
        groupId: tab.groupId,
        isActiveInGroup: groupActiveTabById[tab.groupId] === tab.id
      })
    }
    return entries
  }, [groupActiveTabById, unifiedTabs])

  const floatingGroupId = floatingGroupIdOf(groups)
  // Scope before parking so a layer parks and watches only the tabs it draws.
  const terminalTabs = useMemo(
    () =>
      groupScope
        ? worktreeTerminalTabs.filter((tab) =>
            tabInOverlayScope(assignments.get(tab.id)?.groupId, floatingGroupId, groupScope)
          )
        : worktreeTerminalTabs,
    [assignments, floatingGroupId, groupScope, worktreeTerminalTabs]
  )
  const liveTabIds = useMemo(
    () => (groupScope ? new Set(worktreeTerminalTabs.map((tab) => tab.id)) : null),
    [groupScope, worktreeTerminalTabs]
  )
  const inFloatingScope = groupScope === 'floating'
  const hasSplitGroups =
    !inFloatingScope && groups.filter((group) => group.floating !== true).length > 1

  const activeTerminalTabId = useMemo(() => {
    if (!activeGroupId) {
      return null
    }
    for (const [terminalTabId, assignment] of assignments) {
      if (assignment.groupId === activeGroupId && assignment.isActiveInGroup) {
        return terminalTabId
      }
    }
    return null
  }, [activeGroupId, assignments])

  const parkedEquivalentMountTabIds = useMemo(
    () =>
      withUnadmittedMountTabIds(activationDeferredMountTabIds, backgroundMountTabIds, terminalTabs),
    [activationDeferredMountTabIds, backgroundMountTabIds, terminalTabs]
  )

  const parkedTerminalTabIds = useTerminalTabColdParking({
    worktreeId,
    terminalTabs,
    assignments,
    isWorktreeActive,
    activeTerminalTabId,
    coldParkTerminalPanes,
    isForceParked,
    shouldMeasureHiddenWorktree,
    activityTerminalPortals,
    parkedEquivalentMountTabIds,
    liveTabIds
  })

  if (!worktreePath) {
    return null
  }

  return (
    <>
      {terminalTabs.map((terminalTab) => {
        const assignment = assignments.get(terminalTab.id)
        const isVisible = Boolean(isWorktreeActive && assignment?.isActiveInGroup)
        if (!shouldMountBackgroundWorktreeTab(backgroundMountTabIds, terminalTab.id)) {
          // Only startup holds remain visible here; other visible deferred tabs are admitted in this render.
          return isVisible ? (
            <RetainedPaneHost
              key={terminalTab.id}
              worktreeId={worktreeId}
              groupId={assignment?.groupId}
              isVisible
              unfocusedSplitGroup={hasSplitGroups && assignment?.groupId !== activeGroupId}
              onFocusOwningGroup={focusOwningGroup}
            >
              <TerminalRestoringPlaceholder />
            </RetainedPaneHost>
          ) : null
        }
        // The floating group's visible tab leads its own panel; the active group is never floating.
        const isActive = Boolean(
          isVisible && (assignment?.groupId === activeGroupId || inFloatingScope)
        )
        const activityTerminalPortal = findActivityTerminalPortal(activityTerminalPortals, {
          worktreeId,
          tabId: terminalTab.id
        })
        if (parkedTerminalTabIds.has(terminalTab.id)) {
          return null
        }
        return (
          <TerminalOverlaySlot
            key={terminalTab.id}
            terminalTabId={terminalTab.id}
            terminalGeneration={terminalTab.generation}
            worktreeId={worktreeId}
            worktreePath={worktreePath}
            startupCwd={terminalTab.startupCwd}
            groupId={assignment?.groupId}
            isWorktreeActive={isWorktreeActive}
            isVisible={isVisible}
            isActive={isActive}
            hiddenPrewarm={assignment?.isActiveInGroup === true ? hiddenTerminalPrewarm : null}
            unfocusedSplitGroup={hasSplitGroups && assignment?.groupId !== activeGroupId}
            activityTerminalPortal={activityTerminalPortal}
            onFocusOwningGroup={focusOwningGroup}
            consumeSuppressedPtyExit={consumeSuppressedPtyExit}
            captureEmptiedReaction={captureEmptiedReaction}
          />
        )
      })}
    </>
  )
})

export default TerminalPaneOverlayLayer
