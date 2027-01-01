import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { setActivityTerminalPortals } from './terminal-portal/activity-terminal-portal'
import { useActivityPortalSlots } from './terminal-portal/use-activity-portal-slots'
import { useAgentPaneThreads } from './threads/use-agent-pane-threads'
import { handleActivityFilterFocusShortcut } from './thread-list/activity-filter-focus-shortcut'
import { hasActivityThreadWorkspace } from './thread-list/activity-thread-actions'
import { useActivityThreadActionBindings } from './thread-list/use-activity-thread-action-bindings'
import { ActivityThreadListPane } from './thread-list/activity-thread-list-pane'
import { ActivityThreadDetailPane } from './terminal-portal/activity-thread-detail-pane'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

export default function ActivityPrototypePage(): React.JSX.Element {
  const [query, setQuery] = useState('')
  const activityFilterInputRef = useRef<HTMLInputElement | null>(null)
  // Auto-acknowledge each selected thread turn once.
  const autoAcknowledgedTurnRef = useRef<string | null>(null)
  // Share persisted read-filter preference with the sidebar agent list.
  const readFilter = useAppStoreKey('agentsReadFilter')
  const setReadFilter = appStoreActions.setAgentsReadFilter
  const groupBy = useAppStoreKey('agentsGroupBy')
  const setGroupBy = appStoreActions.setAgentsGroupBy
  const compactMode = useAppStoreKey('agentsCompactMode')
  const setCompactMode = appStoreActions.setAgentsCompactMode
  const showChildAgents = useAppStoreKey('agentsShowChildAgents')
  const setShowChildAgents = appStoreActions.setAgentsShowChildAgents
  const [selectedPaneKey, setSelectedPaneKey] = useState<string | null>(null)
  // 480px keeps thread prompts/actions readable as the primary surface.
  const [threadListWidth, setThreadListWidth] = useState(480)
  const {
    containerRef: threadListRef,
    isResizing: isThreadListResizing,
    onResizeStart
  } = useSidebarResize<HTMLDivElement>({
    isOpen: true,
    width: threadListWidth,
    minWidth: 320,
    maxWidth: 720,
    deltaSign: 1,
    setWidth: setThreadListWidth
  })

  const {
    storeData,
    allThreads,
    selectedPaneKeyIsLive,
    effectiveSelectedPaneKey,
    visibleThreads,
    hiddenChildClearScope,
    markAllReadThreads,
    visibleThreadGroups
  } = useAgentPaneThreads({ query, readFilter, groupBy, selectedPaneKey, showChildAgents })
  if (!selectedPaneKeyIsLive) {
    // Clear vanished pane selection before detail/portal rendering targets it.
    setSelectedPaneKey(null)
  }

  const portal = useActivityPortalSlots({
    allThreads,
    selectedPaneKey: effectiveSelectedPaneKey,
    storeData
  })
  const {
    selectedThread,
    selectedWorktreeAvailable,
    selectedHasLiveTab,
    visibleThread,
    stagedThread,
    activeTargetEl,
    stagedTargetEl,
    visiblePortalReady
  } = portal

  const setActivityPageRef = useCallback((node: HTMLDivElement | null): void => {
    if (!node) {
      // Clear portals only on unmount to avoid flashing behind changed descriptors.
      setActivityTerminalPortals([])
    }
  }, [])

  useEffect(() => {
    const focusActivityFilter = (event: KeyboardEvent): void => {
      handleActivityFilterFocusShortcut({
        activeElement: document.activeElement,
        event,
        input: activityFilterInputRef.current,
        keybindings: useAppStore.getState().keybindings,
        platform: getShortcutPlatform(),
        terminalPortalTargets: [activeTargetEl, stagedTargetEl]
      })
    }

    addAppKeyListener('keydown', focusActivityFilter)
    return () => removeAppKeyListener('keydown', focusActivityFilter)
  }, [activeTargetEl, stagedTargetEl])

  const {
    markThreadRead,
    markThreadUnread,
    markThreadsRead,
    markThreadsUnread,
    selectThread,
    jumpToWorkspace,
    markAllThreadsRead,
    hasUnreadThreads,
    hasCompletedThreads,
    clearThread,
    clearThreads,
    handleClearCompleted
  } = useActivityThreadActionBindings({
    visibleThreads,
    hiddenChildClearScope,
    markAllReadThreads,
    acknowledgeAgents: storeData.acknowledgeAgents,
    unacknowledgeAgents: storeData.unacknowledgeAgents,
    setSelectedPaneKey
  })

  const worktreesByRepo = selectWorktreesByRepo(storeData)
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(storeData)
  const folderWorkspaces = selectFolderWorkspaces(storeData)

  const canJumpToWorkspace = useCallback(
    (thread: Parameters<typeof hasActivityThreadWorkspace>[0]) =>
      hasActivityThreadWorkspace(thread, {
        worktreesByRepo,
        detectedWorktreesByRepo,
        folderWorkspaces,
        floatingWorkspacePath: storeData.floatingWorkspacePath,
        defaultHostId: storeData.defaultHostId
      }),
    [
      worktreesByRepo,
      detectedWorktreesByRepo,
      folderWorkspaces,
      storeData.floatingWorkspacePath,
      storeData.defaultHostId
    ]
  )

  useEffect(() => {
    if (
      !selectedThread ||
      !selectedThread.unread ||
      stagedThread ||
      selectedThread.paneKey !== effectiveSelectedPaneKey
    ) {
      return
    }
    // Remote turn clocks may exceed local acknowledgement time and trigger endless store rewrites (React #185). Auto-read once per turn, never retry by unread status.
    const autoAcknowledgeKey = `${selectedThread.paneKey}:${selectedThread.latestTimestamp}`
    if (autoAcknowledgedTurnRef.current === autoAcknowledgeKey) {
      return
    }
    const selectedThreadHasDetailOnlyView =
      !selectedHasLiveTab || selectedThread.migrationUnsupportedPtyId !== undefined
    const selectedThreadIsVisibleTerminal =
      visibleThread?.paneKey === effectiveSelectedPaneKey && visiblePortalReady
    if (selectedThreadHasDetailOnlyView || selectedThreadIsVisibleTerminal) {
      autoAcknowledgedTurnRef.current = autoAcknowledgeKey
      storeData.acknowledgeAgents([selectedThread.paneKey])
    }
  }, [
    selectedHasLiveTab,
    effectiveSelectedPaneKey,
    selectedThread,
    stagedThread,
    storeData,
    visiblePortalReady,
    visibleThread
  ])

  // Page content reaches window edges; titlebars supply top spacing.
  return (
    <div ref={setActivityPageRef} className="flex h-full min-h-0 flex-col bg-background pb-3">
      <main className="flex min-h-0 flex-1 overflow-hidden">
        <ActivityThreadListPane
          threadListRef={threadListRef}
          threadListWidth={threadListWidth}
          activityFilterInputRef={activityFilterInputRef}
          query={query}
          onQueryChange={setQuery}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          readFilter={readFilter}
          onReadFilterChange={setReadFilter}
          compactMode={compactMode}
          showChildAgents={showChildAgents}
          hasUnreadThreads={hasUnreadThreads}
          onCompactModeChange={setCompactMode}
          onShowChildAgentsChange={setShowChildAgents}
          onMarkAllThreadsRead={markAllThreadsRead}
          hasCompletedThreads={hasCompletedThreads}
          onClearCompleted={handleClearCompleted}
          visibleThreadGroups={visibleThreadGroups}
          visibleThreadCount={visibleThreads.length}
          selectedPaneKey={selectedThread?.paneKey ?? null}
          onSelectThread={selectThread}
          onJumpToWorkspace={jumpToWorkspace}
          onMarkThreadRead={markThreadRead}
          onMarkThreadUnread={markThreadUnread}
          onMarkThreadsRead={markThreadsRead}
          onMarkThreadsUnread={markThreadsUnread}
          onClearThread={clearThread}
          onClearThreads={clearThreads}
          canJumpToWorkspace={canJumpToWorkspace}
          isThreadListResizing={isThreadListResizing}
          onResizeStart={onResizeStart}
        />
        <ActivityThreadDetailPane
          selectedThread={selectedThread}
          selectedHasLiveTab={selectedHasLiveTab}
          selectedWorktreeAvailable={selectedWorktreeAvailable}
          visibleThread={visibleThread}
          stagedThread={stagedThread}
          activePortalSlotId={portal.activeSlotId}
          setPrimaryPortalTarget={portal.setPrimaryPortalTarget}
          setSecondaryPortalTarget={portal.setSecondaryPortalTarget}
          visiblePortalReady={visiblePortalReady}
          visiblePortalUnavailable={portal.visiblePortalUnavailable}
          showTerminalLoadingLabel={portal.showTerminalLoadingLabel}
          visibleThreadCount={visibleThreads.length}
        />
      </main>
    </div>
  )
}
