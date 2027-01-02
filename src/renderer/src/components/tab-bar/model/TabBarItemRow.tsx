import { memo, Suspense, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { shallow } from '@/store/shallow'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import SortableTab from '../terminal-tabs/SortableTab'
import TerminalSortableTab from '../terminal-tabs/TerminalSortableTab'
import EditorFileTab from '../editor-tabs/EditorFileTab'
import BrowserTab from '../browser-tabs/BrowserTab'
import type { DropIndicator } from '../strip/drop-indicator'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'
import { resolveTerminalItemTab, type TabBarItem } from './tab-bar-item-model'
import { chatTabLabel, getTabDragLabel } from './tab-bar-item-label'
import type { TabBarItemActions } from './use-tab-bar-item-actions'
import { useStructuredChatTabPresentation } from '@/runtime/native-chat/naming/structured-conversation-name'
import { readStructuredChatSessionNamingOnTabHost } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { forkSourceTooltipText } from '../../native-chat/fork/fork-marked-name-text'
import { defaultAgentChatLabel } from '../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { useAppStore } from '../../../store/index'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  useLiveTabLabel,
  useLiveTerminalTabTitle
} from '../../../store/keyed-subscriptions/use-keyed-store-hooks'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import type { Bot } from '../../../../../shared/bot-types'
import {
  isBotHomeTab,
  isPinRefusedSideChatTab
} from '../../../../../shared/bots/chats/bot-home-tab'
import {
  botHomeOfSession,
  botSharePersonName,
  isOwnBotHome
} from '../../../../../shared/bots/chats/bot-home-of'
import { useIsSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotPinRule } from '@/lib/bot-host-status'
import { sideChatPinRefusedByRule } from '@/store/slices/tabs/bot-side-chat-pin-rule'
import { BotAvatar } from '../../bots/avatars/BotAvatar'
import { useViewedTeammateName, useViewerHome } from '../../bots/people/use-viewed-teammate-name'
import { BotGroupTabIcon, useBotGroupTabInfo } from '../../bots/groups/BotGroupTabIcon'
import { formatSimulatorTabLabel } from '@/lib/simulator/tabs/simulator-tab-label'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import { renameBotGroupRoom } from '@/lib/bot-group-room-rename'
import { botGroupRenameErrorMessage } from '../../bots/core/bot-presentation'
import { toast } from 'sonner'
import { terminalTabHasUnreadActivity } from '../terminal-tabs/terminal-tab-activity-status'
import { useTranslate } from '@/i18n/use-translate'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const LazyBotGroupThreadDeleteDialog = lazy(() =>
  import('@/components/bots/groups/BotGroupThreadDeleteDialog').then((module) => ({
    default: module.BotGroupThreadDeleteDialog
  }))
)

// Why only values and `actions`: anything a tab draws must be a compared prop, or a skipped render shows it stale.
type TabBarItemRowProps = {
  item: TabBarItem
  bot: Bot | null
  legacyOwner?: string | null
  actions: TabBarItemActions
  worktreeId: string
  groupId: string
  generatedTabTitlesEnabled: boolean
  tabCount: number
  hasTabsToLeft: boolean
  hasTabsToRight: boolean
  isActive: boolean
  isExpanded: boolean
  /** Display-only disambiguated label for colliding plain-shell tabs in this worktree. */
  displayTitleOverride?: string
  /** Underlying folder title for `displayTitleOverride`, kept as a primitive for memo equality. */
  displayTitleBase?: string
  dropIndicator: DropIndicator
  canToggleViewMode: boolean
  isChatView: boolean
  /** Unified tab whose view mode the terminal tab toggles; absent when it has none. */
  viewModeTabId: string | undefined
  canDuplicate: boolean
  canCloseSplitPane: boolean
  /** This editor tab's own status, so a git status write re-renders only the tabs it changed. */
  gitStatus: GitFileStatus | null
}

function TabBarItemRow({
  item,
  bot,
  legacyOwner,
  actions,
  worktreeId,
  groupId,
  generatedTabTitlesEnabled,
  tabCount,
  hasTabsToLeft,
  hasTabsToRight,
  isActive,
  isExpanded,
  displayTitleOverride,
  displayTitleBase,
  dropIndicator,
  canToggleViewMode,
  isChatView,
  viewModeTabId,
  canDuplicate,
  canCloseSplitPane,
  gitStatus
}: TabBarItemRowProps): React.JSX.Element {
  const t = useTranslate()
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null)
  const threadTabRef = useRef<HTMLDivElement | null>(null)
  const liveTerminalTitle = useLiveTerminalTabTitle(
    item.type === 'terminal' ? item.id : null,
    item.type === 'terminal' ? item.data.title : ''
  )
  const hasLiveLabel =
    item.type === 'agent-session' || item.type === 'room' || item.type === 'simulator'
  const liveTabLabel = useLiveTabLabel(
    hasLiveLabel ? item.unifiedTabId : null,
    hasLiveLabel ? item.data.label : ''
  )
  const chatTabItem = item.type === 'agent-session' ? item.data : undefined
  // `bot` is the tab's own host's, or for a tab saved without a host the local bot once this app's
  // records own the workspace; the session then names its Home, as the close command tests it.
  const isBotChat = chatTabItem !== undefined && isBotHomeTab(chatTabItem, bot)
  const pinRule = useBotPinRule(bot)
  const ownHome = chatTabItem !== undefined && isOwnBotHome(bot, chatTabItem.entityId)
  const teammateOf =
    chatTabItem && bot && !ownHome ? botHomeOfSession(bot, chatTabItem.entityId) : null
  // In another person's workspace the Home slot is theirs; only a Home tab reads whose.
  const viewedPerson = useViewedTeammateName(isBotChat ? worktreeId : '')
  const viewerHome = useViewerHome(bot, worktreeId)
  const isViewerHome = chatTabItem?.entityId === viewerHome
  const teammateName = isViewerHome
    ? null
    : isBotChat
      ? viewedPerson
      : bot && teammateOf && teammateOf !== 'owner'
        ? botSharePersonName(bot, teammateOf.accountId)
        : null
  const sharedBot = useIsSharedBotHost(bot?.hostId)
  // Only the viewer's own Home is retitled here; a teammate's comes titled from the host's records.
  const { chatNaming, conversationName, namingFailure, preWork } = useStructuredChatTabPresentation(
    chatTabItem,
    liveTabLabel,
    isBotChat,
    ownHome ? t('bots.tabs.homeTitle', 'Home') : undefined,
    legacyOwner
  )
  const chatLabel = preWork?.label ?? liveTabLabel
  const room = useBotGroupTabInfo(item.type === 'room' ? item.data.entityId : null, liveTabLabel, t)
  const effectiveItem: TabBarItem =
    item.type === 'terminal' && liveTerminalTitle !== item.data.title
      ? { ...item, data: { ...item.data, title: liveTerminalTitle } }
      : item.type === 'agent-session' && chatLabel !== item.data.label
        ? { ...item, data: { ...item.data, label: chatLabel } }
        : item.type === 'room' && room.label !== item.data.label
          ? { ...item, data: { ...item.data, label: room.label } }
          : item.type === 'simulator' && liveTabLabel !== item.data.label
            ? { ...item, data: { ...item.data, label: liveTabLabel } }
            : item
  const ruledHome = useAppStoreKeyWhen(
    isBotChat && pinRule !== null,
    'workspaceSessionReady',
    (ready) => ready,
    false
  )
  const ruledSideChat =
    chatTabItem !== undefined &&
    sideChatPinRefusedByRule(chatTabItem, pinRule) &&
    isPinRefusedSideChatTab(chatTabItem, bot)
  // A room is unread while one of its own members' replies is; a sibling thread's stays on that tab.
  const roomUnread = useAppStoreFieldsWhen(
    item.type === 'room',
    ['unreadTerminalTabs', 'unreadAgentCompletionPanes'],
    (s) =>
      item.type === 'room' &&
      botGroupRoomSessions(item.data.entityId).some((session) =>
        terminalTabHasUnreadActivity({
          terminalTabId: session.id,
          unreadTerminalTabs: s.unreadTerminalTabs,
          unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
        })
      ),
    false
  )
  const terminalDisambiguation =
    displayTitleOverride !== undefined && displayTitleBase !== undefined
      ? { label: displayTitleOverride, baseTitle: displayTitleBase }
      : undefined
  const dragData: TabDragItemData = {
    kind: 'tab',
    isPinned: item.isPinned,
    pinEdge: () => actions.pinEdge(tabCount, item.isPinned, isBotChat),
    worktreeId,
    groupId,
    unifiedTabId: item.unifiedTabId,
    visibleTabId: item.id,
    tabType: item.type,
    label: getTabDragLabel(
      effectiveItem,
      generatedTabTitlesEnabled,
      conversationName,
      t,
      terminalDisambiguation,
      chatNaming.userNamed
    ),
    iconPath: item.type === 'editor' ? item.data.filePath : undefined,
    color: item.type === 'terminal' ? (item.data.color ?? null) : null,
    ...(isBotChat ? { fixedFirst: true as const } : {})
  }
  const needsExecutionHostId =
    effectiveItem.type === 'agent-session' || effectiveItem.type === 'terminal'
  const executionHostId = useAppStoreFieldsWhen(
    needsExecutionHostId,
    workspaceOwnerKeys,
    (state) =>
      effectiveItem.type === 'agent-session'
        ? (structuredAgentSessionOwnerForTab(state, effectiveItem.data) ??
          getExecutionHostIdForWorktree(state, worktreeId))
        : getExecutionHostIdForWorktree(state, worktreeId),
    undefined
  )
  const shared = {
    isActive,
    isPinned: item.isPinned,
    hasTabsToRight,
    hasTabsToLeft,
    tabCount,
    onTogglePin: () => actions.togglePinned(item),
    onCloseSplitPane: canCloseSplitPane ? actions.closeSplitPane : undefined,
    dragData,
    dropIndicator
  }
  const sortableTabProps = {
    ...shared,
    executionHostId,
    unifiedTabId: item.unifiedTabId,
    groupId,
    onClose: actions.close,
    onCloseOthers: actions.closeOthers,
    onCloseToRight: actions.closeToRight,
    onCloseToLeft: actions.closeToLeft,
    onSetCustomTitle: actions.setCustomTitle,
    onSetTabColor: actions.setTabColor
  }
  if (effectiveItem.type === 'terminal') {
    return (
      <TerminalSortableTab
        {...sortableTabProps}
        tab={resolveTerminalItemTab(
          effectiveItem.data,
          generatedTabTitlesEnabled,
          terminalDisambiguation
        )}
        signalTitle={effectiveItem.data.title}
        canToggleViewMode={canToggleViewMode}
        isChatView={isChatView}
        onToggleViewMode={viewModeTabId ? () => actions.toggleViewMode(viewModeTabId) : undefined}
        isExpanded={isExpanded}
        onActivate={actions.activateTerminal}
        onToggleExpand={actions.togglePaneExpand}
      />
    )
  }
  if (effectiveItem.type === 'agent-session') {
    const chatTab = effectiveItem.data
    const effectiveAgent = preWork?.agent
    const nativeChat = { sessionId: chatTab.entityId, agent: effectiveAgent }
    const showsUserName = chatNaming.userNamed && conversationName !== null
    const customLabel = showsUserName ? null : chatTab.customLabel
    const forkSourceId = chatNaming.forkSourceId
    const fork = forkSourceId
      ? {
          describeSource: () =>
            forkSourceTooltipText(
              t,
              readStructuredChatSessionNamingOnTabHost(
                chatTab,
                forkSourceId,
                useAppStore.getState()
              ),
              defaultAgentChatLabel(effectiveAgent)
            )
        }
      : undefined
    return (
      <SortableTab
        {...sortableTabProps}
        tab={{
          id: effectiveItem.id,
          worktreeId,
          title: conversationName ?? chatTabLabel(chatTab.label, t),
          customTitle: customLabel,
          color: chatTab.color
        }}
        titleIsUserNamed={showsUserName}
        // Why: a chat records its provider, so its title or turn state must never re-identify it.
        agent={
          agentTypeToIconAgent(nativeChat.agent) ??
          (nativeChat.agent && nativeChat.agent !== 'unknown' ? nativeChat.agent : null)
        }
        isExpanded={isExpanded}
        onActivate={actions.activateAgentSession}
        onToggleExpand={actions.togglePaneExpand}
        canSplitTerminal={false}
        nativeChat={nativeChat}
        // A legacy tab alias hides the host name, so hide its naming failure too; host renames clear failures on the host.
        namingFailure={customLabel ? null : namingFailure}
        fork={fork}
        closable={!isBotChat}
        canPin={!ruledSideChat}
        isBotHome={ruledHome}
        canContinueInTerminal={bot === null}
        identityIcon={
          bot ? <BotAvatar bot={bot} className="size-3 rounded-[3px] text-3xs" /> : undefined
        }
        identityDetail={
          teammateName !== null
            ? t('bots.tabs.personHomeDetail', '{{name}}’s Home: their main chat with this agent.', {
                name: teammateName
              })
            : isBotChat || isViewerHome
              ? sharedBot || bot?.shareViewer
                ? t(
                    'bots.tabs.teammateHomeDetail',
                    'Home: your main chat with this agent. Your requests and its replies to you land here.'
                  )
                : t(
                    'bots.tabs.homeDetail',
                    "Home: the bot's main chat. Its memory, automations and requests from others land here."
                  )
              : bot
                ? t('bots.tabs.sideDetail', 'Side chat: a separate topic with this bot.')
                : undefined
        }
      />
    )
  }
  if (effectiveItem.type === 'room') {
    const deleteThreadId = room.group && room.threadId ? room.threadId : null
    return (
      <>
        <SortableTab
          {...sortableTabProps}
          tab={{
            id: effectiveItem.id,
            worktreeId,
            title: effectiveItem.data.label,
            customTitle: effectiveItem.data.customLabel,
            color: effectiveItem.data.color
          }}
          agent={null}
          isExpanded={false}
          onActivate={actions.activateAgentSession}
          onToggleExpand={() => {}}
          canSplitTerminal={false}
          onDeleteThread={deleteThreadId ? () => setDeletingThreadId(deleteThreadId) : undefined}
          tabRef={deleteThreadId ? threadTabRef : undefined}
          // A room's name is its group's or its thread's, kept on the group's host, not on this tab.
          onSetCustomTitle={(_tabId, name) => {
            renameBotGroupRoom(
              effectiveItem.data.entityId,
              name,
              effectiveItem.data.customLabel ?? effectiveItem.data.label
            ).catch((error: unknown) => toast.error(botGroupRenameErrorMessage(error)))
          }}
          identityIcon={<BotGroupTabIcon members={room.members} />}
          identityDetail={
            room.members.length > 0
              ? room.members.map((member) => member.name).join(', ')
              : undefined
          }
          unread={roomUnread}
        />
        {deletingThreadId && room.group ? (
          <Suspense fallback={null}>
            <LazyBotGroupThreadDeleteDialog
              group={room.group}
              threadId={deletingThreadId}
              returnFocusRef={threadTabRef}
              onClose={() => setDeletingThreadId(null)}
            />
          </Suspense>
        ) : null}
      </>
    )
  }
  const closeScope = {
    onCloseOthers: () => actions.closeOthers(effectiveItem.id),
    onCloseToRight: () => actions.closeToRight(effectiveItem.id),
    onCloseToLeft: () => actions.closeToLeft(effectiveItem.id)
  }
  if (effectiveItem.type === 'browser') {
    return (
      <BrowserTab
        {...shared}
        {...closeScope}
        tab={effectiveItem.data}
        onActivate={() => actions.activateBrowserTab(effectiveItem.id)}
        onClose={() => actions.closeBrowserTab(effectiveItem.id)}
        onDuplicate={
          canDuplicate
            ? () => actions.duplicateBrowserTab(effectiveItem.id, effectiveItem.unifiedTabId)
            : undefined
        }
      />
    )
  }
  const fileTabProps = {
    ...shared,
    ...closeScope,
    gitStatus,
    onActivate: () => actions.activateFile(effectiveItem.id),
    onClose: () => actions.closeFile(effectiveItem.id),
    onCloseAll: actions.closeAllFiles
  }
  if (effectiveItem.type === 'simulator') {
    const simulatorLabel = formatSimulatorTabLabel(effectiveItem.data.label, t)
    const simulatorFile: OpenFile & { tabId: string } = {
      id: item.id,
      tabId: item.id,
      filePath: simulatorLabel,
      relativePath: simulatorLabel,
      worktreeId,
      language: 'simulator',
      isPreview: false,
      isDirty: false,
      mode: 'edit'
    }
    return <EditorFileTab {...fileTabProps} file={simulatorFile} onMakePermanent={() => {}} />
  }
  return (
    <EditorFileTab
      {...fileTabProps}
      file={effectiveItem.data}
      onMakePermanent={() =>
        actions.makePreviewFilePermanent(effectiveItem.data.id, effectiveItem.data.tabId)
      }
    />
  )
}

// Why field-by-field: the strip rebuilds every `item` and its `data` on any tab write, so identity never survives.
function sameTabBarItemRowProps(previous: TabBarItemRowProps, next: TabBarItemRowProps): boolean {
  const { item: previousItem, ...previousRest } = previous
  const { item: nextItem, ...nextRest } = next
  const { data: previousData, ...previousIdentity } = previousItem
  const { data: nextData, ...nextIdentity } = nextItem
  return (
    shallow(previousRest, nextRest) &&
    shallow(previousIdentity, nextIdentity) &&
    shallow(previousData, nextData)
  )
}

export default memo(TabBarItemRow, sameTabBarItemRowProps)
