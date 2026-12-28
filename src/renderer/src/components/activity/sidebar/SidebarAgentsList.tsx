import React, { useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { SidebarActivityBadge, useSidebarActivitySummary } from './sidebar-activity-badge'
import { activityThreadStatusId } from '@/components/activity/threads/activity-thread-presentation'
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import { Input } from '@/components/ui/input'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { hasActivityThreadWorkspace } from '@/components/activity/thread-list/activity-thread-actions'
import { useActivityThreadActionBindings } from '@/components/activity/thread-list/use-activity-thread-action-bindings'
import { LoadingMarker } from '@/components/sidebar/SidebarLoadingStatus'
import { SidebarActivityList } from './sidebar-activity-list-preload'
import { useAgentPaneThreads } from '@/components/activity/threads/use-agent-pane-threads'
import { getFocusedAgentPaneKeyForWorktree } from '@/components/sidebar/workspace-card/activity/focused-agent-row-highlight'
import { ActivityThreadOptionsMenu } from '@/components/activity/thread-list/activity-thread-options-menu'
import type {
  ActivityGroupBy,
  ThreadReadFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

/** Select threads by revealing their existing panes; threads whose panes are gone remain listed but inert. */
export type SidebarAgentsListProps = {
  active: boolean
  readFilter: ThreadReadFilter
  setReadFilter: (filter: ThreadReadFilter) => void
  groupBy: ActivityGroupBy
  setGroupBy: (groupBy: ActivityGroupBy) => void
  query: string
  setQuery: (query: string) => void
  badgeTarget?: HTMLElement | null
  badgeTooltipTarget?: HTMLElement | null
  optionsTarget?: HTMLElement | null
  scrollTopRef?: React.MutableRefObject<number>
}

// Selection follows the focused pane, so clearing the last row leaves nothing to deselect.
const keepFocusedPaneSelection = (): void => {}

export default function SidebarAgentsList({
  active,
  badgeTarget,
  badgeTooltipTarget,
  ...listProps
}: SidebarAgentsListProps & { visible: boolean }): React.JSX.Element | null {
  useUiLanguageRevision()
  const showChildAgents = useAppStoreKey('agentsShowChildAgents')
  const selectedPaneKey = useAppStore((s) =>
    active && s.activeWorktreeId ? getFocusedAgentPaneKeyForWorktree(s, s.activeWorktreeId) : null
  )

  const threads = useAgentPaneThreads({
    query: listProps.query,
    readFilter: listProps.readFilter,
    groupBy: listProps.groupBy,
    selectedPaneKey,
    showChildAgents,
    badgeOnly: !active
  })
  const { visibleThreads } = threads

  const counts = { attention: 0, working: 0 }
  for (const thread of visibleThreads) {
    if (!thread.currentAgentState) {
      continue
    }
    const status = activityThreadStatusId(thread)
    if (agentListStatusNeedsYou(status)) {
      counts.attention += 1
    } else if (status === 'working' || status === 'monitoring') {
      counts.working += 1
    }
  }

  const summary = useSidebarActivitySummary(counts)
  const badge = (
    <>
      {badgeTarget
        ? createPortal(<SidebarActivityBadge summary={summary} counts={counts} />, badgeTarget)
        : null}
      {badgeTooltipTarget && summary ? createPortal(summary, badgeTooltipTarget) : null}
    </>
  )
  if (!active || (!listProps.visible && !SidebarActivityList.isLoaded())) {
    return badge
  }

  return (
    <>
      {badge}
      <SidebarAgentsListBody {...listProps} threads={threads} />
    </>
  )
}

function SidebarAgentsListBody({
  visible,
  readFilter,
  setReadFilter,
  groupBy,
  setGroupBy,
  query,
  setQuery,
  optionsTarget,
  scrollTopRef,
  threads
}: Omit<SidebarAgentsListProps, 'active' | 'badgeTarget' | 'badgeTooltipTarget'> & {
  visible: boolean
  threads: ReturnType<typeof useAgentPaneThreads>
}): React.JSX.Element {
  const t = useTranslate()
  const compactMode = useAppStoreKey('agentsCompactMode')
  const setCompactMode = appStoreActions.setAgentsCompactMode
  const showSearch = useAppStoreKey('agentsShowSearch')
  const setShowSearch = appStoreActions.setAgentsShowSearch
  const showChildAgents = useAppStoreKey('agentsShowChildAgents')
  const setShowChildAgents = appStoreActions.setAgentsShowChildAgents
  const activityFilterInputRef = useRef<HTMLInputElement | null>(null)
  // The Activity page owns the triage shortcuts while it is open; one owner keeps a chord to one move.
  const ownsInboxShortcuts = useAppStoreKey('activeView', (activeView) => activeView !== 'activity')

  const handleShowSearchChange = useCallback(
    (visible: boolean) => {
      setShowSearch(visible)
      if (!visible) {
        setQuery('')
        return
      }
      // Focus after the newly visible input mounts.
      requestAnimationFrame(() => activityFilterInputRef.current?.focus())
    },
    [setQuery, setShowSearch]
  )

  const {
    storeData,
    effectiveSelectedPaneKey,
    visibleThreads,
    hiddenChildClearScope,
    markAllReadThreads,
    visibleThreadGroups
  } = threads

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
    unacknowledgeAgents: storeData.unacknowledgeAgents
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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showSearch ? (
        <div className="shrink-0 border-b border-border px-2 py-1.5">
          <Input
            ref={activityFilterInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                handleShowSearchChange(false)
              }
            }}
            placeholder={t(
              'auto.components.activity.ActivityPrototypePage.795cbf26e2',
              'Filter...'
            )}
            className="h-7 w-full text-[11px] shadow-none focus-visible:ring-0"
            aria-label={t('auto.components.activity.ActivityPrototypePage.search', 'Search')}
          />
        </div>
      ) : null}
      <SidebarActivityList.WithFallback
        recoveryEnabled={visible}
        fallback={visible ? <LoadingMarker /> : null}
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
        selectedPaneKey={effectiveSelectedPaneKey}
        onSelectThread={selectThread}
        onJumpToWorkspace={jumpToWorkspace}
        onMarkThreadRead={markThreadRead}
        onMarkThreadUnread={markThreadUnread}
        onMarkThreadsRead={markThreadsRead}
        onMarkThreadsUnread={markThreadsUnread}
        onClearThread={clearThread}
        onClearThreads={clearThreads}
        canJumpToWorkspace={canJumpToWorkspace}
        allowMarkUnreadWhenSelected
        showJumpAction={false}
        showFilterControls={false}
        showOptionsMenu={false}
        showInlineActions={false}
        scrollTopRef={scrollTopRef}
        onInboxDeselect={ownsInboxShortcuts ? keepFocusedPaneSelection : undefined}
      />
      {optionsTarget
        ? createPortal(
            <ActivityThreadOptionsMenu
              groupBy={groupBy}
              onGroupByChange={setGroupBy}
              compactMode={compactMode}
              showChildAgents={showChildAgents}
              hasUnreadThreads={hasUnreadThreads}
              hasCompletedThreads={hasCompletedThreads}
              onCompactModeChange={setCompactMode}
              onShowChildAgentsChange={setShowChildAgents}
              onMarkAllThreadsRead={markAllThreadsRead}
              onClearCompleted={handleClearCompleted}
              showSearch={showSearch}
              onShowSearchChange={handleShowSearchChange}
              unreadOnly={readFilter === 'unread'}
              onUnreadOnlyChange={(unreadOnly) => setReadFilter(unreadOnly ? 'unread' : 'all')}
            />,
            optionsTarget
          )
        : null}
    </div>
  )
}
