import { memo, useCallback, useId, useLayoutEffect, useMemo } from 'react'
import { createWorktreePanePrewarm } from '@/lib/pane-manager/terminal-rendering/pane-webgl-prewarm'
import { useShallow } from '@/store/shallow'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  findActivityTerminalPortal,
  type ActivityTerminalPortalTarget
} from '../../activity/terminal-portal/activity-terminal-portal'
import { getTerminalPrewarmWorktrees } from '../../terminal/worktree-prewarm/terminal-worktree-prewarm'
import type { HiddenTerminalPrewarm } from '../controller/terminal-pane-types'
import {
  shouldMountBackgroundWorktreeTab,
  withUnadmittedMountTabIds
} from '@/store/terminals/mounting/background-terminal-worktree-mount'
import {
  forgetChatLayer,
  reportChatLayerTabs
} from '../../native-chat/pane/routing/native-chat-closed-tab-release'
import { useNativeChatToggleShortcut } from '../../native-chat/pane/routing/use-native-chat-toggle-shortcut'
import { RetainedPaneHost } from '../../tab-group/retained-pane/RetainedPaneHost'
import { TerminalOverlaySlot } from './TerminalOverlaySlot'
import { captureWorkspaceEmptiedReaction } from '../../../lib/workspace/tabs/close/workspace-emptied-reaction'
import { TerminalRestoringPlaceholder } from './TerminalRestoringPlaceholder'
import { useTerminalTabColdParking } from '../parking/lifecycle/use-terminal-tab-cold-parking'
import { reportTerminalOverlayParkedVerdict } from '../../terminal/workspace-mounting/mounted-worktree-lru-eviction'
import { appStoreActions } from '@/store/actions'

type TerminalOverlayAssignment = {
  unifiedTabId: string
  groupId: string
  isActiveInGroup: boolean
}

const EMPTY_TERMINAL_TABS: readonly TerminalTab[] = []
const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_OVERLAY = {
  terminalTabs: EMPTY_TERMINAL_TABS,
  unifiedTabs: EMPTY_UNIFIED_TABS,
  groups: EMPTY_GROUPS,
  activeGroupId: undefined
}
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
  ownsNativeChatToggleShortcut = true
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
}): React.JSX.Element | null {
  const { terminalTabs, unifiedTabs, groups, activeGroupId } = useAppStoreFields(
    ['tabsByWorktree', 'unifiedTabsByWorktree', 'groupsByWorktree', 'activeGroupIdByWorktree'],
    useShallow((state) => {
      const terminalTabs = state.tabsByWorktree[worktreeId]
      if (!terminalTabs?.length) {
        return EMPTY_OVERLAY
      }
      return {
        terminalTabs,
        unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
        groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
        activeGroupId: state.activeGroupIdByWorktree[worktreeId]
      }
    })
  )
  const focusGroup = appStoreActions.focusGroup
  const consumeSuppressedPtyExit = appStoreActions.consumeSuppressedPtyExit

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

  const layerId = useId()
  // Keyed by unified tab ids so title/status updates do not re-report every owned tab.
  const ownedKey = [...assignments.values()].map((entry) => entry.unifiedTabId).join('\n')
  const ownedTabIds = useMemo(() => new Set(ownedKey ? ownedKey.split('\n') : []), [ownedKey])
  useLayoutEffect(() => {
    reportChatLayerTabs(layerId, worktreeId, ownedTabIds)
  }, [layerId, ownedTabIds, worktreeId])
  // A removed workspace unmounts its layer without a tab-set change.
  useLayoutEffect(() => () => forgetChatLayer(layerId, worktreeId), [layerId, worktreeId])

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
    parkedEquivalentMountTabIds
  })

  useLayoutEffect(
    () => reportTerminalOverlayParkedVerdict(worktreeId, parkedTerminalTabIds),
    [worktreeId, parkedTerminalTabIds]
  )

  // Keep the same lease across title updates, including while a sibling hydrates scrollback.
  const prewarmTabIds = useShallow((tabs: readonly TerminalTab[]) => {
    if (!hiddenTerminalPrewarm || isWorktreeActive) {
      return null
    }
    const ids = new Set<string>()
    for (const { id } of tabs) {
      if (
        assignments.get(id)?.isActiveInGroup &&
        shouldMountBackgroundWorktreeTab(backgroundMountTabIds, id) &&
        !parkedTerminalTabIds.has(id) &&
        !findActivityTerminalPortal(activityTerminalPortals, { worktreeId, tabId: id })
      ) {
        ids.add(id)
      }
    }
    return ids
  })(terminalTabs)

  const prewarm = useMemo(() => {
    if (!prewarmTabIds || !hiddenTerminalPrewarm) {
      return null
    }
    if (hiddenTerminalPrewarm === 'layout') {
      return 'layout'
    }
    const focus =
      activeTerminalTabId && prewarmTabIds.has(activeTerminalTabId) ? activeTerminalTabId : null
    return createWorktreePanePrewarm(focus, {
      targetTabIds: prewarmTabIds,
      isHovered: () => getTerminalPrewarmWorktrees().get(worktreeId)?.has('hover') === true,
      onFocusedReady: hiddenTerminalPrewarm.onFocusedReady
    })
  }, [activeTerminalTabId, hiddenTerminalPrewarm, prewarmTabIds, worktreeId])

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
              unfocusedSplitGroup={groups.length > 1 && assignment?.groupId !== activeGroupId}
              onFocusOwningGroup={focusOwningGroup}
            >
              <TerminalRestoringPlaceholder />
            </RetainedPaneHost>
          ) : null
        }
        if (!worktreePath) {
          return null
        }
        const isActive = Boolean(isVisible && assignment?.groupId === activeGroupId)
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
            hiddenPrewarm={prewarmTabIds?.has(terminalTab.id) ? prewarm : null}
            unfocusedSplitGroup={groups.length > 1 && assignment?.groupId !== activeGroupId}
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
