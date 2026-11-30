import { Activity, memo, Suspense, useCallback, useId, useLayoutEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import { useWindowBackdropActive } from '@/app-shell/appearance/window-backdrop'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { RetainedPaneHost } from '../../../tab-group/retained-pane/RetainedPaneHost'
import { NativeChatComposerEditorOwner } from '../../composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '../../host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '../ownership/native-chat-pane-lifetime'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { NativeChatViewTabContext } from '../ownership/native-chat-view-memory'
import { chatViewRetention, useRetainedChatViewKey } from './native-chat-view-retention'
import { forgetChatLayer, reportChatLayerTabs } from './native-chat-closed-tab-release'
import { chatTabPaneIds, projectChatTabLayouts } from '@/lib/workspace/tabs/chat-tab-layout'
import { useChatTabLayouts } from '@/lib/workspace/tabs/chat-tab-layout-state'
import { activateStructuredAgentSessionTabOnOwner } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { ChatTabPaneTree } from './ChatTabPaneTree'

const NativeChatView = lazy(() => import('../../NativeChatView'))
const BotGroupChat = lazy(() =>
  import('../../../bots/BotGroupChat').then((module) => ({ default: module.BotGroupChat }))
)

type StructuredAgentSessionTab = Tab & {
  contentType: 'agent-session'
  agentSessionAgent: NonNullable<Tab['agentSessionAgent']>
}

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

const StructuredAgentSessionOverlaySlot = memo(function StructuredAgentSessionOverlaySlot({
  tab,
  groupId,
  isActive,
  isFocusedGroup,
  preparingHandoff,
  inChatSplit
}: {
  tab: StructuredAgentSessionTab
  groupId: string | undefined
  isActive: boolean
  isFocusedGroup: boolean
  preparingHandoff: boolean
  inChatSplit: boolean
}): React.JSX.Element | null {
  // Resolve from the tab’s recorded host because workspace ids can collide across hosts.
  const owner = useAppStore((state) => structuredAgentSessionOwnerForTab(state, tab))
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  const effectsConnected = isActive || preparingHandoff
  const viewTab = useMemo(
    () => ({ tabId: tab.id, worktreeId: tab.worktreeId, conversation: `${owner}:${tab.entityId}` }),
    [tab.id, tab.worktreeId, owner, tab.entityId]
  )
  const focusChat = useCallback(() => {
    if (!inChatSplit || !isActive || !target) {
      return
    }
    const state = useAppStore.getState()
    const group = state.groupsByWorktree[tab.worktreeId]?.find((entry) => entry.id === groupId)
    if (group?.activeTabId === tab.id) {
      return
    }
    state.activateTab(tab.id, { worktreeId: tab.worktreeId })
    activateStructuredAgentSessionTabOnOwner(tab.worktreeId, tab.entityId, target, {
      callerOnly: true
    })
  }, [groupId, inChatSplit, isActive, tab, target])
  if (!target) {
    return null
  }
  return (
    <div
      className="relative isolate flex min-h-0 min-w-0 flex-1 overflow-hidden"
      data-structured-agent-session-overlay-tab-id={tab.id}
      onPointerDown={focusChat}
      onFocusCapture={focusChat}
    >
      <NativeChatViewTabContext value={viewTab}>
        <NativeChatPaneLifetime key={`${owner}:${tab.entityId}`} isVisible={effectsConnected}>
          <NativeChatHostOutageOwner target={target}>
            <NativeChatComposerEditorOwner>
              <ActivityPortalContainer visible={isActive}>
                <Activity mode={effectsConnected ? 'visible' : 'hidden'}>
                  <Suspense fallback={null}>
                    <NativeChatView
                      mode="structured"
                      tabId={tab.id}
                      groupId={groupId}
                      sessionId={tab.entityId}
                      agent={tab.agentSessionAgent}
                      isVisible={isActive}
                      isFocusedGroup={isFocusedGroup}
                      target={target}
                    />
                  </Suspense>
                </Activity>
              </ActivityPortalContainer>
            </NativeChatComposerEditorOwner>
          </NativeChatHostOutageOwner>
        </NativeChatPaneLifetime>
      </NativeChatViewTabContext>
    </div>
  )
})

/** A bot group's room: retained like a chat so switching tabs never remounts it. */
const RoomOverlaySlot = memo(function RoomOverlaySlot({
  tab,
  isActive,
  isFocusedGroup,
  hasSplitGroups,
  onFocusOwningGroup
}: {
  tab: Tab
  isActive: boolean
  isFocusedGroup: boolean
  hasSplitGroups: boolean
  onFocusOwningGroup: (groupId: string) => void
}): React.JSX.Element {
  const backdropActive = useWindowBackdropActive()
  return (
    <RetainedPaneHost
      groupId={tab.groupId}
      isVisible={isActive}
      dimmed={hasSplitGroups && !isFocusedGroup && !backdropActive}
      data-room-overlay-tab-id={tab.id}
      onFocusOwningGroup={onFocusOwningGroup}
    >
      <Suspense fallback={null}>
        <BotGroupChat
          roomId={tab.entityId}
          tabId={tab.id}
          isVisible={isActive}
          isFocusedGroup={isFocusedGroup}
        />
      </Suspense>
    </RetainedPaneHost>
  )
})

const StructuredAgentSessionPaneOverlayLayer = memo(
  function StructuredAgentSessionPaneOverlayLayer({
    worktreeId,
    isWorktreeActive
  }: {
    worktreeId: string
    isWorktreeActive: boolean
  }): React.JSX.Element {
    const { unifiedTabs, groups, activeGroupId, preparingHandoff } = useAppStore(
      useShallow((state) => ({
        unifiedTabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
        groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
        activeGroupId: state.activeGroupIdByWorktree[worktreeId],
        preparingHandoff: Boolean(
          state.activeView === 'terminal' &&
          state.activePendingCreationId &&
          state.pendingWorktreeCreations[state.activePendingCreationId]?.worktreeId ===
            worktreeId &&
          state.pendingWorktreeCreations[state.activePendingCreationId]?.chatInputHandedOff
        )
      }))
    )
    const focusGroup = useAppStore((state) => state.focusGroup)
    const focusOwningGroup = useCallback(
      (groupId: string) => focusGroup(worktreeId, groupId),
      [focusGroup, worktreeId]
    )
    const groupActiveTabById = useMemo(
      () => new Map(groups.map((group) => [group.id, group.activeTabId] as const)),
      [groups]
    )
    const structuredTabs = useMemo(
      () => unifiedTabs.filter((tab): tab is StructuredAgentSessionTab => isStructuredTab(tab)),
      [unifiedTabs]
    )
    const layouts = useChatTabLayouts(worktreeId)
    const projection = useMemo(
      () => projectChatTabLayouts(layouts, structuredTabs),
      [layouts, structuredTabs]
    )
    const backdropActive = useWindowBackdropActive()
    const roomTabs = useMemo(
      () => unifiedTabs.filter((tab) => tab.contentType === 'room'),
      [unifiedTabs]
    )
    const isActive = (tab: Tab) =>
      Boolean(isWorktreeActive && groupActiveTabById.get(tab.groupId) === tab.id)
    const layerId = useId()
    const tabById = useMemo(
      () => new Map(structuredTabs.map((tab) => [tab.id, tab])),
      [structuredTabs]
    )
    // Why: walk groups and the few retained chats, not every tab: an eviction re-renders background layers.
    const shownKey =
      isWorktreeActive || preparingHandoff
        ? groups
            .flatMap(({ activeTabId }) => {
              if (activeTabId === null || !tabById.has(activeTabId)) {
                return []
              }
              const rootId = projection.rootByTabId.get(activeTabId)
              const layout = rootId === undefined ? undefined : projection.panesByRoot.get(rootId)
              return layout ? chatTabPaneIds(layout) : [activeTabId]
            })
            .join('\n')
        : ''
    useLayoutEffect(() => {
      chatViewRetention.show(layerId, shownKey ? shownKey.split('\n') : [])
    }, [layerId, shownKey])
    useLayoutEffect(() => () => chatViewRetention.show(layerId, []), [layerId])
    // Keyed by the ids, so a tab's title or status change doesn't resubscribe every owned tab.
    const ownedKey = structuredTabs.map((tab) => tab.id).join('\n')
    const ownedTabIds = useMemo(() => new Set(ownedKey ? ownedKey.split('\n') : []), [ownedKey])
    useLayoutEffect(() => {
      reportChatLayerTabs(layerId, worktreeId, ownedTabIds)
    }, [layerId, ownedTabIds, worktreeId])
    // A removed workspace unmounts its layer without a tab-set change.
    useLayoutEffect(() => () => forgetChatLayer(layerId, worktreeId), [layerId, worktreeId])
    // Why: only shown chats and a few recently shown ones stay mounted, so memory doesn't grow with chats visited.
    const retainedKey = useRetainedChatViewKey(ownedTabIds)
    const mountedRootIds = new Set(
      [...shownKey.split('\n'), ...retainedKey.split('\n')].map(
        (id) => projection.rootByTabId.get(id) ?? id
      )
    )

    return (
      <>
        {[...mountedRootIds]
          .flatMap((id) => tabById.get(id) ?? [])
          .map((tab) => {
            const selected = groupActiveTabById.get(tab.groupId)
            const selectedRoot = selected
              ? (projection.rootByTabId.get(selected) ?? selected)
              : null
            const visible = isWorktreeActive && selectedRoot === tab.id
            const layout = projection.panesByRoot.get(tab.id)
            const renderChat = (id: string): React.ReactNode => {
              const chat = tabById.get(id)
              return chat ? (
                <StructuredAgentSessionOverlaySlot
                  key={chat.id}
                  tab={chat}
                  groupId={chat.groupId}
                  isActive={visible}
                  isFocusedGroup={visible && selected === id && chat.groupId === activeGroupId}
                  preparingHandoff={preparingHandoff && selected === id}
                  inChatSplit={layout !== undefined}
                />
              ) : null
            }
            return (
              <RetainedPaneHost
                key={tab.id}
                groupId={tab.groupId}
                isVisible={visible}
                dimmed={groups.length > 1 && tab.groupId !== activeGroupId && !backdropActive}
                onFocusOwningGroup={focusOwningGroup}
              >
                {layout ? (
                  <ChatTabPaneTree pane={layout} worktreeId={worktreeId} renderChat={renderChat} />
                ) : (
                  renderChat(tab.id)
                )}
              </RetainedPaneHost>
            )
          })}
        {roomTabs.map((tab) => (
          <RoomOverlaySlot
            key={tab.id}
            tab={tab}
            isActive={isActive(tab)}
            isFocusedGroup={isActive(tab) && tab.groupId === activeGroupId}
            hasSplitGroups={groups.length > 1}
            onFocusOwningGroup={focusOwningGroup}
          />
        ))}
      </>
    )
  }
)

export default StructuredAgentSessionPaneOverlayLayer
