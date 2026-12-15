import { memo } from 'react'
import { useTranslation } from 'react-i18next'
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
import { getTabDragLabel } from './tab-bar-item-label'
import type { TabBarItemActions } from './use-tab-bar-item-actions'
import {
  useStructuredChatTabWorkerActivity,
  useStructuredChatTabNaming,
  useStructuredChatTabNamingFailure,
  useStructuredChatTabPreWorkPresentation
} from '@/runtime/native-chat/naming/structured-conversation-name'
import { readStructuredChatSessionNamingOnTabHost } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  forkMarkedNameText,
  forkSourceTooltipText
} from '../../native-chat/fork/fork-marked-name-text'
import { stripLeadingAgentTitleDecoration } from '../../../../../shared/agent-status/title/agent-title-decoration'
import { defaultAgentChatLabel } from '../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { useAppStore } from '../../../store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  useLiveTabLabel,
  useLiveTerminalTabTitle
} from '../../../store/keyed-subscriptions/use-keyed-store-hooks'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { useBotForChatTab } from '../../bots/bot-workspace'
import { isBotHomeTab, isPinRefusedSideChatTab } from '../../../../../shared/bots/bot-home-tab'
import {
  botHomeOfSession,
  botSharePersonName,
  isOwnBotHome
} from '../../../../../shared/bots/bot-home-of'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotPinRule } from '@/lib/bot-host-status'
import { sideChatPinRefusedByRule } from '@/store/slices/tabs/bot-side-chat-pin-rule'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { BotAvatar } from '../../bots/BotAvatar'
import { BotGroupTabIcon, useBotGroupTabMembers } from '../../bots/BotGroupTabIcon'
import { formatSimulatorTabLabel } from '@/lib/simulator/tabs/simulator-tab-label'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import { renameBotGroupRoom } from '@/lib/bot-group-room-rename'
import { botGroupRenameErrorMessage } from '../../bots/bot-presentation'
import { toast } from 'sonner'
import { terminalTabHasUnreadActivity } from '../terminal-tabs/terminal-tab-activity-status'
import { useTranslate } from '@/i18n/use-translate'

// Why only values and `actions`: anything a tab draws must be a compared prop, or a skipped render shows it stale.
type TabBarItemRowProps = {
  item: TabBarItem
  actions: TabBarItemActions
  worktreeId: string
  groupId: string
  generatedTabTitlesEnabled: boolean
  tabCount: number
  hasTabsToLeft: boolean
  hasTabsToRight: boolean
  isActive: boolean
  isExpanded: boolean
  /** Live agent from the status projection so mid-chat harness switches update the tab icon without mutating layout. */
  liveAgent?: string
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
  actions,
  worktreeId,
  groupId,
  generatedTabTitlesEnabled,
  tabCount,
  hasTabsToLeft,
  hasTabsToRight,
  isActive,
  isExpanded,
  liveAgent,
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
  // Why: the tabs' labels come from `translate()`, which a skipped render would leave in the old language.
  useTranslation()
  const liveTerminalTitle = useLiveTerminalTabTitle(
    item.type === 'terminal' ? item.id : null,
    item.type === 'terminal' ? item.data.title : ''
  )
  const live = item.type === 'agent-session' || item.type === 'room' || item.type === 'simulator'
  const liveTabLabel = useLiveTabLabel(live ? item.unifiedTabId : null, live ? item.data.label : '')
  const chatTabItem = item.type === 'agent-session' ? item.data : undefined
  const workerActivity = useStructuredChatTabWorkerActivity(chatTabItem)
  const chatNaming = useStructuredChatTabNaming(chatTabItem)
  const namingFailure = useStructuredChatTabNamingFailure(chatTabItem)
  const bot = useBotForChatTab(worktreeId, chatTabItem?.executionHostId)
  // `bot` is the tab's own host's, or for a tab saved without a host the local bot once this app's
  // records own the workspace; the session then names its Home, as the close command tests it.
  const isBotChat = chatTabItem !== undefined && isBotHomeTab(chatTabItem, bot)
  const pinRule = useBotPinRule(bot)
  const ownHome = chatTabItem !== undefined && isOwnBotHome(bot, chatTabItem.entityId)
  const teammateOf =
    chatTabItem && bot && !ownHome ? botHomeOfSession(bot, chatTabItem.entityId) : null
  const teammateName =
    bot && teammateOf && teammateOf !== 'owner'
      ? botSharePersonName(bot, teammateOf.accountId)
      : null
  const sharedHost = useSharedBotHostOf(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  // Only the viewer's own Home is retitled here; a teammate's comes titled from the host's records.
  const conversationName = ownHome ? t('bots.tabs.homeTitle', 'Home') : chatNaming.name
  const preWork = useStructuredChatTabPreWorkPresentation(
    chatTabItem,
    liveAgent,
    liveTabLabel,
    conversationName,
    chatNaming.userNamed,
    isBotChat
  )
  const chatLabel = preWork?.label ?? liveTabLabel
  const effectiveItem: TabBarItem =
    item.type === 'terminal' && liveTerminalTitle !== item.data.title
      ? { ...item, data: { ...item.data, title: liveTerminalTitle } }
      : item.type === 'agent-session' && chatLabel !== item.data.label
        ? { ...item, data: { ...item.data, label: chatLabel } }
        : item.type === 'room' && liveTabLabel !== item.data.label
          ? { ...item, data: { ...item.data, label: liveTabLabel } }
          : item.type === 'simulator' && liveTabLabel !== item.data.label
            ? { ...item, data: { ...item.data, label: liveTabLabel } }
            : item
  const ruledHome = useAppStoreKey('workspaceSessionReady') && pinRule !== null && isBotChat
  const ruledSideChat = useAppStore(
    (state) =>
      item.type === 'agent-session' &&
      sideChatPinRefusedByRule(item.data, pinRule) &&
      isPinRefusedSideChatTab(item.data, bot, hostlessChatsAreLocal(state, worktreeId))
  )
  const roomMembers = useBotGroupTabMembers(item.type === 'room' ? item.data.entityId : null)
  // A room is unread while one of its own members' replies is; a sibling thread's stays on that tab.
  const roomUnread = useAppStoreFields(
    ['unreadTerminalTabs', 'unreadAgentCompletionPanes'],
    (s) =>
      item.type === 'room' &&
      botGroupRoomSessions(item.data.entityId).some((session) =>
        terminalTabHasUnreadActivity({
          terminalTabId: session.id,
          unreadTerminalTabs: s.unreadTerminalTabs,
          unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
        })
      )
  )
  const terminalDisambiguation =
    displayTitleOverride !== undefined && displayTitleBase !== undefined
      ? { label: displayTitleOverride, baseTitle: displayTitleBase }
      : undefined
  const dragData: TabDragItemData = {
    kind: 'tab',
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
    const effectiveAgent = preWork?.agent ?? liveAgent ?? chatTab.agentSessionAgent
    const nativeChat = { sessionId: chatTab.entityId, agent: effectiveAgent }
    const customLabel = chatNaming.userNamed && conversationName ? null : chatTab.customLabel
    const forkSourceId = chatNaming.forkSourceId
    const fork = forkSourceId
      ? {
          markedTitle: forkMarkedNameText(
            t,
            customLabel ?? stripLeadingAgentTitleDecoration(conversationName ?? chatTab.label)
          ),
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
          title: conversationName ?? chatTab.label,
          customTitle: customLabel,
          color: chatTab.color
        }}
        // Why: a chat records its provider, so its title or turn state must never re-identify it.
        agent={agentTypeToIconAgent(nativeChat.agent)}
        isExpanded={false}
        onActivate={actions.activateAgentSession}
        onToggleExpand={() => {}}
        canSplitTerminal={false}
        nativeChat={nativeChat}
        workerActivity={workerActivity}
        // A tab the user named does not show the generated name, so neither does its failure.
        namingFailure={customLabel || chatNaming.userNamed ? null : namingFailure}
        fork={fork}
        closable={!isBotChat}
        canPin={!ruledSideChat}
        isBotHome={ruledHome}
        canContinueInTerminal={bot === null}
        identityIcon={
          bot ? <BotAvatar bot={bot} className="size-3 rounded-[3px] text-3xs" /> : undefined
        }
        identityDetail={
          isBotChat
            ? sharedHost !== null || bot?.shareViewer
              ? t(
                  'bots.tabs.teammateHomeDetail',
                  'Home: your main chat with this agent. Your requests and its replies to you land here.'
                )
              : t(
                  'bots.tabs.homeDetail',
                  "Home: the bot's main chat. Its memory, automations and requests from others land here."
                )
            : teammateName !== null
              ? t(
                  'bots.tabs.personHomeDetail',
                  '{{name}}’s Home: their main chat with this agent.',
                  {
                    name: teammateName
                  }
                )
              : bot
                ? t('bots.tabs.sideDetail', 'Side chat: a separate topic with this bot.')
                : undefined
        }
      />
    )
  }
  if (effectiveItem.type === 'room') {
    return (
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
        // A room's name is its group's or its thread's, kept on the group's host, not on this tab.
        onSetCustomTitle={(_tabId, name) => {
          renameBotGroupRoom(
            effectiveItem.data.entityId,
            name,
            effectiveItem.data.customLabel ?? effectiveItem.data.label
          ).catch((error: unknown) => toast.error(botGroupRenameErrorMessage(error)))
        }}
        identityIcon={<BotGroupTabIcon members={roomMembers} />}
        identityDetail={
          roomMembers.length > 0 ? roomMembers.map((member) => member.name).join(', ') : undefined
        }
        unread={roomUnread}
      />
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
