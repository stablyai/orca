import { useCallback, useMemo, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { useAppStore } from '../../store/index'
import type { AppState } from '../../store/types'
import { cn } from '@/lib/class-names'
import { TabGroupHeaderStrip } from './panel/TabGroupHeaderStrip'
import { TabSidePanel } from './panel/TabSidePanel'
import { useTabSidePanelEnabled } from './panel/use-tab-side-panel-enabled'
import {
  ALL_OUTER_EDGES,
  tabGroupOuterEdgeAttributes,
  tabGroupPaneFrameAttributes,
  type TabGroupEdgeTouch
} from './panel/tab-group-frame'
import { getTabPaneBodyDroppableId } from './drag/useTabDragSplit'
import type { HoveredTabInsertion } from './drag/tab-insertion'
import { tabGroupBodyAnchorName } from './retained-pane/tab-group-body-anchor'
import { registerTabGroupBody } from './retained-pane/tab-group-body-geometry'
import { observeTabGroupBodyGridSize } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import {
  toVisibleTabType,
  type Tab,
  type TabContentType,
  type TabGroup
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { useEditorGroupFileDropOwner } from '../editor/file-drop/use-editor-group-file-drop-owner'
import { useBotForWorkspace } from '../bots/bot-workspace'
import { BotPausedBanner } from '../bots/BotPausedBanner'
import { useWindowBackdropActive } from '@/app-shell/appearance/window-backdrop'
import { SplitPaneLanding } from './landing/SplitPaneLanding'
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
    if (
      last &&
      last.activeTabId === activeTabId &&
      last.activeTabEntityId === activeTabEntityId &&
      last.activeTabContentType === activeTabContentType &&
      last.activeTabIsStructured === activeTabIsStructured &&
      last.showsSplitLanding === showsSplitLanding
    ) {
      return last
    }
    last = {
      activeTabId,
      activeTabEntityId,
      activeTabContentType,
      activeTabIsStructured,
      showsSplitLanding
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
  isTabDragActive = false,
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
  isTabDragActive?: boolean
  hoveredTabInsertion?: HoveredTabInsertion | null
}): React.JSX.Element {
  const [selectBodyState] = useState(createTabGroupBodyStateSelector)
  const {
    activeTabId,
    activeTabEntityId,
    activeTabContentType,
    activeTabIsStructured,
    showsSplitLanding
  } = useAppStore((state) => selectBodyState(state, worktreeId, groupId))
  // Keep the strip mounted only while visible or while its quick-command dialog is open.
  const quickCommandEditorOpen = useIsQuickCommandEditorOpen(worktreeId)
  const stripVisible = isVisible || quickCommandEditorOpen
  const usesSidePanel = useTabSidePanelEnabled(worktreeId)
  // A bot's page chrome sits in the top-right strip, the one that spacing flag marks, so splits show it once.
  const bot = useBotForWorkspace(reserveClosedExplorerToggleSpace ? worktreeId : null)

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

  const { setNodeRef: setBodyDropRef } = useDroppable({
    id: getTabPaneBodyDroppableId(groupId),
    data: {
      kind: 'pane-body',
      groupId,
      worktreeId
    },
    disabled: !isTabDragActive
  })
  const setBodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      setBodyDropRef(node)
      if (!node) {
        return undefined
      }
      const unregisterBody = registerTabGroupBody(groupId, node)
      const stopGridSizeReport = observeTabGroupBodyGridSize(node)
      return () => {
        unregisterBody()
        stopGridSizeReport()
        setBodyDropRef(null)
      }
    },
    [groupId, setBodyDropRef]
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
      // Why grid over a wrapper: split geometry reads the panel as the body's parent, and toggling must not remount the body.
      className={cn(
        'group/tab-group relative flex-1 min-w-0 min-h-0 overflow-hidden',
        usesSidePanel
          ? cn(
              'grid grid-cols-[minmax(0,1fr)_auto] [&>[data-bot-paused-banner]]:col-span-2',
              bot?.paused ? 'grid-rows-[auto_auto_minmax(0,1fr)]' : 'grid-rows-[auto_minmax(0,1fr)]'
            )
          : 'flex flex-col'
      )}
      onPointerDown={(event) => {
        // Why: a focus-keeping press (the empty pane's Close pane button) must not make this pane active before it closes.
        if (!isFocusKeepingPress(event.target)) {
          focusGroup()
        }
      }}
      // Why: keyboard/AT focus can enter a split group without a pointer event.
      onFocusCapture={focusGroup}
    >
      {/* Each visible split needs its own strip; hidden workspaces keep only a height-preserving spacer so body overlay anchors stay exact with zero strip subscriptions. */}
      {stripVisible ? (
        <TabGroupHeaderStrip
          groupId={groupId}
          worktreeId={worktreeId}
          isFocused={isFocused}
          hasSplitGroups={hasSplitGroups}
          isTopEdge={isTopEdge}
          isShellTopStrip={isShellTopStrip}
          reservedRightWidth={reservedRightWidth}
          reserveClosedExplorerToggleSpace={reserveClosedExplorerToggleSpace}
          reserveCollapsedSidebarHeaderSpace={reserveCollapsedSidebarHeaderSpace}
          hoveredTabInsertion={hoveredTabInsertion}
          usesSidePanel={usesSidePanel}
        />
      ) : (
        <div
          className={cn(
            'shrink-0',
            isTopEdge ? 'h-(--app-header-height)' : 'h-(--split-tab-strip-height)',
            usesSidePanel && 'col-span-2'
          )}
          aria-hidden="true"
        />
      )}

      {bot?.paused ? (
        <BotPausedBanner
          bot={bot}
          {...tabGroupOuterEdgeAttributes(outerEdges, isTopEdge && !isShellTopStrip)}
        />
      ) : null}
      <div
        ref={setBodyRef}
        data-tab-group-body-id={groupId}
        {...tabGroupOuterEdgeAttributes(
          usesSidePanel ? { ...outerEdges, right: false } : outerEdges,
          (isTopEdge && !isShellTopStrip) || Boolean(bot?.paused)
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
        {/* Why: the empty anchor places the agent-sessions tip in terminal-area content. */}
        {isFocused ? (
          <div
            className="pointer-events-none absolute inset-x-0 top-1/4 h-px"
            data-contextual-tour-target="workspace-agent-terminal-tip"
            data-active-content-type={activeTabContentType ?? undefined}
          />
        ) : null}
        {activeTabId &&
          activeTabEntityId &&
          activeTabContentType &&
          toVisibleTabType(activeTabContentType) === 'editor' && (
            <TabGroupEditorSlot
              activeFileId={activeTabEntityId}
              activeViewStateId={activeTabId}
              isVisible={isVisible}
              isFocused={isFocused}
              markdownAnnotationsEnabled={markdownAnnotationsEnabled}
              attachEditorFileDropOwner={attachEditorFileDropOwner}
            />
          )}

        {isVisible && showsSplitLanding ? (
          <SplitPaneLanding
            worktreeId={worktreeId}
            groupId={groupId}
            autoFocus={isFocused}
            onClosePane={hasSplitGroups ? closeGroup : undefined}
          />
        ) : null}
      </div>
      {usesSidePanel ? (
        <TabSidePanel
          showTabs={stripVisible}
          groupId={groupId}
          worktreeId={worktreeId}
          isFocused={isFocused}
          hasSplitGroups={hasSplitGroups}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      ) : null}
    </div>
  )
}
