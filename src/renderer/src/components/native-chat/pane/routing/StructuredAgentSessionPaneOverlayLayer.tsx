import { Activity, memo, Suspense, useCallback, useId, useLayoutEffect, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { takePendingChatPaneFlash } from '@/lib/pane-manager/pane-focus/focused-pane-rim-flash'
import { RetainedPaneHost } from '../../../tab-group/retained-pane/RetainedPaneHost'
import { PaneCard } from '../../../tab-group/panel/PaneCard'
import { NativeChatComposerEditorOwner } from '../../composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '../../host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '../ownership/native-chat-pane-lifetime'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { NativeChatViewTabContext } from '../ownership/native-chat-view-memory'
import { forgetChatLayer, reportChatLayerTabs } from './native-chat-closed-tab-release'
import { useMaximizedGroupId } from '@/store/slices/tabs/use-maximized-group-id'
import { appStoreActions } from '@/store/actions'

const NativeChatView = lazy(() => import('../../NativeChatView'))
const BotGroupChat = lazy(() =>
  import('../../../bots/groups/BotGroupChat').then((module) => ({ default: module.BotGroupChat }))
)

type StructuredAgentSessionTab = Tab & {
  contentType: 'agent-session'
  agentSessionAgent: NonNullable<Tab['agentSessionAgent']>
}

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_STRUCTURED_TABS: readonly StructuredAgentSessionTab[] = []

const StructuredAgentSessionOverlaySlot = memo(function StructuredAgentSessionOverlaySlot({
  tab,
  groupId,
  isActive,
  isFocusedGroup,
  preparingHandoff,
  hasSplitGroups,
  onFocusOwningGroup
}: {
  tab: StructuredAgentSessionTab
  groupId: string | undefined
  isActive: boolean
  isFocusedGroup: boolean
  preparingHandoff: boolean
  hasSplitGroups: boolean
  onFocusOwningGroup: ((groupId: string) => void) | undefined
}): React.JSX.Element | null {
  // Resolve from the tab’s recorded host because workspace ids can collide across hosts.
  const owner = useAppStore((state) => structuredAgentSessionOwnerForTab(state, tab))
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  const effectsConnected = isActive || preparingHandoff
  const viewTab = useMemo(
    () => ({ tabId: tab.id, worktreeId: tab.worktreeId, conversation: `${owner}:${tab.entityId}` }),
    [tab.id, tab.worktreeId, owner, tab.entityId]
  )
  const takeChatPaneFlash = useCallback(
    (pane: HTMLElement) => takePendingChatPaneFlash(tab.id, pane),
    [tab.id]
  )
  if (!target) {
    return null
  }
  return (
    <RetainedPaneHost
      worktreeId={tab.worktreeId}
      groupId={groupId}
      isVisible={isActive}
      unfocusedSplitGroup={hasSplitGroups && !isFocusedGroup}
      data-structured-agent-session-overlay-tab-id={tab.id}
      onFocusOwningGroup={onFocusOwningGroup}
      onShown={takeChatPaneFlash}
    >
      <PaneCard>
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
      </PaneCard>
    </RetainedPaneHost>
  )
})

/** A bot group's room: mounted only while visible, with transcript LRU + tab view memory keeping tab switches instant. */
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
  const viewTab = useMemo(
    () => ({ tabId: tab.id, worktreeId: tab.worktreeId, conversation: `room:${tab.entityId}` }),
    [tab.id, tab.worktreeId, tab.entityId]
  )
  return (
    <RetainedPaneHost
      worktreeId={tab.worktreeId}
      groupId={tab.groupId}
      isVisible={isActive}
      unfocusedSplitGroup={hasSplitGroups && !isFocusedGroup}
      data-room-overlay-tab-id={tab.id}
      onFocusOwningGroup={onFocusOwningGroup}
    >
      <PaneCard>
        <NativeChatViewTabContext value={viewTab}>
          <Suspense fallback={null}>
            <BotGroupChat
              roomId={tab.entityId}
              tabId={tab.id}
              isVisible={isActive}
              isFocusedGroup={isFocusedGroup}
            />
          </Suspense>
        </NativeChatViewTabContext>
      </PaneCard>
    </RetainedPaneHost>
  )
})

const StructuredAgentSessionPaneOverlayLayer = memo(
  function StructuredAgentSessionPaneOverlayLayer({
    worktreeId,
    isWorktreeActive,
    useWindowChatSurface = false
  }: {
    worktreeId: string
    isWorktreeActive: boolean
    /** When true, window-level NativeChatSurfaceHost mounts structured chats; this layer only tracks closed tabs and rooms. */
    useWindowChatSurface?: boolean
  }): React.JSX.Element {
    const { unifiedTabs, groups, activeGroupId, preparingHandoff } = useAppStoreFields(
      [
        'unifiedTabsByWorktree',
        'groupsByWorktree',
        'activeGroupIdByWorktree',
        'activeView',
        'activePendingCreationId',
        'pendingWorktreeCreations'
      ],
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
    const focusGroup = appStoreActions.focusGroup
    // A maximized group covers the worktree, so other groups' chats hide rather than track a dead anchor.
    const maximizedGroupId = useMaximizedGroupId(worktreeId)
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
    const roomTabs = useMemo(
      () => unifiedTabs.filter((tab) => tab.contentType === 'room'),
      [unifiedTabs]
    )
    const isActive = (tab: Tab) =>
      Boolean(
        isWorktreeActive &&
        groupActiveTabById.get(tab.groupId) === tab.id &&
        (maximizedGroupId === undefined || tab.groupId === maximizedGroupId)
      )
    const layerId = useId()
    // Keyed by the ids, so a tab's title or status change doesn't resubscribe every owned tab.
    const ownedKey = [...structuredTabs, ...roomTabs].map((tab) => tab.id).join('\n')
    const ownedTabIds = useMemo(() => new Set(ownedKey ? ownedKey.split('\n') : []), [ownedKey])
    useLayoutEffect(() => {
      reportChatLayerTabs(layerId, worktreeId, ownedTabIds)
    }, [layerId, ownedTabIds, worktreeId])
    // A removed workspace unmounts its layer without a tab-set change.
    useLayoutEffect(() => () => forgetChatLayer(layerId, worktreeId), [layerId, worktreeId])
    const visibleStructuredTabs = useMemo(
      () =>
        useWindowChatSurface || (!isWorktreeActive && !preparingHandoff)
          ? EMPTY_STRUCTURED_TABS
          : structuredTabs.filter(
              (tab) =>
                groupActiveTabById.get(tab.groupId) === tab.id &&
                (maximizedGroupId === undefined || tab.groupId === maximizedGroupId)
            ),
      [
        useWindowChatSurface,
        isWorktreeActive,
        preparingHandoff,
        structuredTabs,
        groupActiveTabById,
        maximizedGroupId
      ]
    )
    const visibleRoomTabs = useMemo(
      () =>
        !isWorktreeActive
          ? EMPTY_UNIFIED_TABS
          : roomTabs.filter(
              (tab) =>
                groupActiveTabById.get(tab.groupId) === tab.id &&
                (maximizedGroupId === undefined || tab.groupId === maximizedGroupId)
            ),
      [isWorktreeActive, roomTabs, groupActiveTabById, maximizedGroupId]
    )
    const hasSplitGroups = groups.length > 1 && maximizedGroupId === undefined

    return (
      <>
        {visibleStructuredTabs.map((tab) => (
          <StructuredAgentSessionOverlaySlot
            key={tab.id}
            tab={tab}
            groupId={tab.groupId}
            isActive={isActive(tab)}
            preparingHandoff={preparingHandoff && groupActiveTabById.get(tab.groupId) === tab.id}
            isFocusedGroup={isActive(tab) && tab.groupId === activeGroupId}
            hasSplitGroups={hasSplitGroups}
            onFocusOwningGroup={focusOwningGroup}
          />
        ))}
        {visibleRoomTabs.map((tab) => (
          <RoomOverlaySlot
            key={tab.id}
            tab={tab}
            isActive={isActive(tab)}
            isFocusedGroup={isActive(tab) && tab.groupId === activeGroupId}
            hasSplitGroups={hasSplitGroups}
            onFocusOwningGroup={focusOwningGroup}
          />
        ))}
      </>
    )
  }
)

export default StructuredAgentSessionPaneOverlayLayer
