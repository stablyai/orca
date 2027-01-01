import { useCallback, useMemo, useRef, useState } from 'react'
import { useAppStore } from '../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '../../store/types'
import { TabGroupHeaderStrip } from './panel/TabGroupHeaderStrip'
import {
  ALL_OUTER_EDGES,
  tabGroupOuterEdgeAttributes,
  tabGroupPaneFrameAttributes,
  type TabGroupEdgeTouch
} from './panel/tab-group-frame'
import { TabGroupBodyDroppable } from './drag/TabGroupBodyDroppable'
import type { HoveredTabInsertion } from './drag/tab-insertion'
import { tabGroupBodyAnchorName } from './retained-pane/tab-group-body-anchor'
import { registerTabGroupBody } from './retained-pane/tab-group-body-geometry'
import { observeTabGroupBodyGridSize } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import {
  toVisibleTabType,
  type Tab,
  type TabContentType,
  type TabGroup
} from '#shared/workspace-layout/tab-groups/tab-types'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { useEditorGroupFileDropOwner } from '../editor/file-drop/use-editor-group-file-drop-owner'
import { findBotByWorkspace, useWorkspaceAgents } from '@/lib/bots/workspaces/bot-workspace'
import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { BotPausedBanner } from '../bots/home-chat/BotPausedBanner'
import { useWindowBackdropActive } from '@/app-shell/appearance/window-backdrop'
import { SplitPaneLanding } from './landing/SplitPaneLanding'
import {
  AllTabsElsewhereNotice,
  useAllTabsElsewhere
} from '../terminal/workbench/AllTabsElsewhereNotice'
import { isSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { TabGroupEditorSlot } from './TabGroupEditorSlot'
import { useIsQuickCommandEditorOpen } from '../tab-bar/quick-commands/quick-command-editor-presence'
import { captureWorkspaceEmptiedReaction } from '../../lib/workspace/tabs/close/workspace-emptied-reaction'
import { isFocusKeepingPress } from '@/lib/overlay-interaction/focus-keeping-press'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_UNIFIED_TABS: readonly Tab[] = []

export type TabGroupBodyState = {
  activeTabId: string | null
  activeTabEntityId: string | null
  activeTabContentType: TabContentType | null
  activeTabIsStructured: boolean
  showsSplitLanding: boolean
  groupIsEmpty: boolean
}

/** Caches per-workspace bucket identities before searching so unchanged workspaces skip traversal. */
export function createTabGroupBodyStateSelector(): (
  state: AppState,
  worktreeId: string,
  groupId: string
) => TabGroupBodyState {
  let lastWorktreeId: string | null = null
  let lastGroupId: string | null = null
  let lastGroups: readonly TabGroup[] | undefined
  let lastUnifiedTabs: readonly Tab[] | undefined
  let lastLandingWorktreeId: string | undefined
  let last: TabGroupBodyState | null = null
  return (state, worktreeId, groupId) => {
    const groups = state.groupsByWorktree[worktreeId]
    const unifiedTabs = state.unifiedTabsByWorktree[worktreeId]
    const landingWorktreeId = state.splitLandingGroupIds?.[groupId]
    if (
      last !== null &&
      lastWorktreeId === worktreeId &&
      lastGroupId === groupId &&
      lastGroups === groups &&
      lastUnifiedTabs === unifiedTabs &&
      lastLandingWorktreeId === landingWorktreeId
    ) {
      return last
    }
    lastWorktreeId = worktreeId
    lastGroupId = groupId
    lastGroups = groups
    lastUnifiedTabs = unifiedTabs
    lastLandingWorktreeId = landingWorktreeId
    const group = (groups ?? EMPTY_GROUPS).find((candidate) => candidate.id === groupId)
    const activeItemId = group?.activeTabId ?? null
    const activeTab = activeItemId
      ? (unifiedTabs ?? EMPTY_UNIFIED_TABS).find(
          (candidate) => candidate.groupId === groupId && candidate.id === activeItemId
        )
      : undefined
    const activeTabId = activeTab?.id ?? null
    const activeTabEntityId = activeTab?.entityId ?? null
    const activeTabContentType = activeTab?.contentType ?? null
    const activeTabIsStructured =
      activeTab !== undefined && (isStructuredTab(activeTab) || activeTab.contentType === 'room')
    const showsSplitLanding = isSplitLandingGroup(state, worktreeId, group)
    const groupIsEmpty = (group?.tabOrder.length ?? 0) === 0
    if (
      last &&
      last.activeTabId === activeTabId &&
      last.activeTabEntityId === activeTabEntityId &&
      last.activeTabContentType === activeTabContentType &&
      last.activeTabIsStructured === activeTabIsStructured &&
      last.showsSplitLanding === showsSplitLanding &&
      last.groupIsEmpty === groupIsEmpty
    ) {
      return last
    }
    last = {
      activeTabId,
      activeTabEntityId,
      activeTabContentType,
      activeTabIsStructured,
      showsSplitLanding,
      groupIsEmpty
    }
    return last
  }
}

export default function TabGroupPanel({
  groupId,
  worktreeId,
  isVisible,
  isFocused,
  hasSplitGroups,
  isTopEdge = true,
  isShellTopStrip = false,
  outerEdges = ALL_OUTER_EDGES,
  markdownAnnotationsEnabled = true,
  reservedRightWidth,
  reserveClosedExplorerToggleSpace,
  reserveCollapsedSidebarHeaderSpace,
  stripLeading,
  stripTrailing,
  hoveredTabInsertion = null
}: {
  groupId: string
  worktreeId: string
  isVisible: boolean
  isFocused: boolean
  hasSplitGroups: boolean
  isTopEdge?: boolean
  isShellTopStrip?: boolean
  outerEdges?: TabGroupEdgeTouch
  /** Off for scratch workspaces (the floating panel) whose markdown is not a review surface. */
  markdownAnnotationsEnabled?: boolean
  reservedRightWidth?: number
  reserveClosedExplorerToggleSpace: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
  /** Window chrome drawn inside the strip when the strip is the window's only bar (tab windows). */
  stripLeading?: React.ReactNode
  stripTrailing?: React.ReactNode
  isTabDragActive?: boolean
  hoveredTabInsertion?: HoveredTabInsertion | null
}): React.JSX.Element {
  const [selectBodyState] = useState(createTabGroupBodyStateSelector)
  const {
    activeTabId,
    activeTabEntityId,
    activeTabContentType,
    activeTabIsStructured,
    showsSplitLanding,
    groupIsEmpty
  } = useAppStore((state) => selectBodyState(state, worktreeId, groupId))
  // Every tab moved to tab windows: keep the new-tab landing and say where they went.
  const allTabsElsewhere = useAllTabsElsewhere(worktreeId, isVisible && groupIsEmpty)
  const wrapTabs = useAppStoreKey('settings', (settings) => settings?.wrapWorkspaceTabs === true)
  const [tabRows, setTabRows] = useState(1)
  // TabGroupSplitLayout then draws TabGroupTitleBar above the strips, so none of them share a row with the window's controls.
  const underTitleBar = wrapTabs && isShellTopStrip
  // Keep the strip mounted only while visible or while its quick-command dialog is open.
  const quickCommandEditorOpen = useIsQuickCommandEditorOpen(worktreeId)
  // A bot's page chrome sits in the top-right strip, the one that spacing flag marks, so splits show it once.
  const bots = useWorkspaceAgents(reserveClosedExplorerToggleSpace ? worktreeId : null)
  const hostId = useAppStoreFieldsWhen(
    bots.some((entry) => entry.paused),
    [
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (state) =>
      getSelectedFolderTwinHostId(state, worktreeId) ??
      selectActiveTabForWorktree(state, worktreeId)?.executionHostId,
    undefined
  )
  // With no known host, never offer Resume against an arbitrary copy.
  const bot = hostId || bots.length === 1 ? findBotByWorkspace(bots, worktreeId, hostId) : null

  const focusGroup = useCallback(() => {
    useAppStore.getState().focusGroup(worktreeId, groupId)
  }, [groupId, worktreeId])

  const closeGroup = useCallback(() => {
    const whenEmptied = captureWorkspaceEmptiedReaction(worktreeId)
    const state = useAppStore.getState()
    const items = [...(state.unifiedTabsByWorktree[worktreeId] ?? [])].filter(
      (item) => item.groupId === groupId
    )
    for (const item of items) {
      dispatchWorkspaceTabCommand({
        type: 'close',
        target: { kind: 'tab', worktreeId, tabId: item.id },
        skipEmptyCheck: true
      })
    }
    state.closeEmptyGroup(worktreeId, groupId)
    whenEmptied()
  }, [groupId, worktreeId])

  const bodyNodeRef = useRef<HTMLDivElement | null>(null)
  const setBodyDropRefRef = useRef<((node: HTMLDivElement | null) => void) | null>(null)
  const setBodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      bodyNodeRef.current = node
      setBodyDropRefRef.current?.(node)
      if (!node) {
        return undefined
      }
      const unregisterBody = registerTabGroupBody(groupId, node)
      const stopGridSizeReport = observeTabGroupBodyGridSize(node)
      return () => {
        unregisterBody()
        stopGridSizeReport()
        bodyNodeRef.current = null
        setBodyDropRefRef.current?.(null)
      }
    },
    [groupId]
  )
  const attachEditorFileDropOwner = useEditorGroupFileDropOwner({ worktreeId, groupId })
  const backdropActive = useWindowBackdropActive()
  // Why: per-group anchor-name lets the worktree-level overlay position panes without remounting live surfaces.
  const bodyAnchorName = tabGroupBodyAnchorName(groupId)
  // Why: memoize so a fresh style object each render doesn't break downstream memoization keyed on referential equality.
  const bodyAnchorStyle = useMemo(
    () => ({ anchorName: bodyAnchorName }) as React.CSSProperties,
    [bodyAnchorName]
  )

  return (
    <div
      // Why: store focus, not DOM focus, so clicking the sidebar or a dialog keeps the active tab's underline.
      data-unfocused-split-group={hasSplitGroups && !isFocused ? '' : undefined}
      data-split-group={hasSplitGroups ? '' : undefined}
      // Why: the strip paints the active pane's surface (main.css); chat and terminal panes don't use --background.
      data-active-chat-surface={activeTabIsStructured ? '' : undefined}
      data-active-terminal-surface={activeTabContentType === 'terminal' ? '' : undefined}
      {...tabGroupPaneFrameAttributes(hasSplitGroups)}
      className="group/tab-group relative flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden"
      onPointerDown={(event) => {
        // Closing a tab or pane must not activate it on press.
        if (!isFocusKeepingPress(event.target, event.button)) {
          focusGroup()
        }
      }}
      // Why: keyboard/AT focus can enter a split group without a pointer event.
      onFocusCapture={focusGroup}
    >
      {/* Each visible split needs its own strip; hidden workspaces keep only a height-preserving spacer so body overlay anchors stay exact with zero strip subscriptions. */}
      {isVisible || quickCommandEditorOpen ? (
        <TabGroupHeaderStrip
          groupId={groupId}
          worktreeId={worktreeId}
          isFocused={isFocused}
          hasSplitGroups={hasSplitGroups}
          isTopEdge={isTopEdge && !underTitleBar}
          isShellTopStrip={isShellTopStrip && !underTitleBar}
          reservedRightWidth={reservedRightWidth}
          reserveClosedExplorerToggleSpace={reserveClosedExplorerToggleSpace && !underTitleBar}
          reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace && !underTitleBar}
          leading={stripLeading}
          trailing={stripTrailing}
          hoveredTabInsertion={hoveredTabInsertion}
          wrapTabs={wrapTabs}
          onTabRowsChange={setTabRows}
        />
      ) : (
        <div
          className={`box-content shrink-0 ${isTopEdge && !underTitleBar ? 'h-(--app-header-height)' : 'h-(--split-tab-strip-height)'}`}
          // Wrapped rows keep their height too, or each workspace switch would resize the terminals below.
          style={{
            paddingBottom: wrapTabs
              ? `calc(${tabRows - 1} * (var(--pill-height) + var(--tab-row-gap)))`
              : undefined
          }}
          aria-hidden="true"
        />
      )}

      {bot?.paused ? (
        <BotPausedBanner
          key={bot.hostId}
          bot={bot}
          {...tabGroupOuterEdgeAttributes(
            outerEdges,
            (isTopEdge && !isShellTopStrip) || underTitleBar
          )}
        />
      ) : null}
      <TabGroupBodyDroppable
        groupId={groupId}
        worktreeId={worktreeId}
        bodyNodeRef={bodyNodeRef}
        setBodyDropRefRef={setBodyDropRefRef}
      />
      <div
        ref={setBodyRef}
        data-tab-group-body-id={groupId}
        {...tabGroupOuterEdgeAttributes(
          outerEdges,
          (isTopEdge && !isShellTopStrip) || underTitleBar || Boolean(bot?.paused)
        )}
        data-translucent-tab-body={
          activeTabContentType === 'terminal' || (activeTabIsStructured && backdropActive)
            ? ''
            : undefined
        }
        data-worktree-id={worktreeId}
        className="relative isolate flex-1 min-h-0 overflow-hidden"
        style={bodyAnchorStyle}
      >
        {activeTabId &&
          activeTabEntityId &&
          activeTabContentType &&
          toVisibleTabType(activeTabContentType) === 'editor' && (
            <TabGroupEditorSlot
              worktreeId={worktreeId}
              activeFileId={activeTabEntityId}
              activeViewStateId={activeTabId}
              isVisible={isVisible}
              isFocused={isFocused}
              markdownAnnotationsEnabled={markdownAnnotationsEnabled}
              attachEditorFileDropOwner={attachEditorFileDropOwner}
            />
          )}

        {isVisible && (showsSplitLanding || allTabsElsewhere) ? (
          <SplitPaneLanding
            worktreeId={worktreeId}
            groupId={groupId}
            autoFocus={isFocused}
            onClosePane={hasSplitGroups ? closeGroup : undefined}
            header={allTabsElsewhere ? <AllTabsElsewhereNotice windows={allTabsElsewhere} /> : null}
          />
        ) : null}
        {/* Keep the agent tip last so changing focus does not restyle the editor after MathML loads. */}
        {isFocused ? (
          <div
            className="pointer-events-none absolute inset-x-0 top-1/4 h-px"
            data-contextual-tour-target="workspace-agent-terminal-tip"
            data-active-content-type={activeTabContentType ?? undefined}
          />
        ) : null}
      </div>
    </div>
  )
}
