import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { shallow } from 'zustand/shallow'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import SortableTab from '../terminal-tabs/SortableTab'
import TerminalSortableTab from '../terminal-tabs/TerminalSortableTab'
import EditorFileTab from '../editor-tabs/EditorFileTab'
import BrowserTab from '../browser-tabs/BrowserTab'
import type { DropIndicator } from '../strip/drop-indicator'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'
import { getTabDragLabel, resolveTerminalItemTab, type TabBarItem } from './tab-bar-item-model'
import type { TabBarItemActions } from './use-tab-bar-item-actions'
import {
  useStructuredChatTabNaming,
  useStructuredChatTabNamingFailure
} from '@/runtime/native-chat/naming/structured-conversation-name'
import { readStructuredChatSessionNamingOnTabHost } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  forkMarkedNameText,
  forkSourceTooltipText
} from '../../native-chat/fork/fork-marked-name-text'
import { stripLeadingAgentTitleDecoration } from '../../../../../shared/agent-status/title/agent-title-decoration'
import { defaultAgentChatLabel } from '../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { useAppStore } from '../../../store/index'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { useBotForChatTab } from '../../bots/bot-workspace'
import { isBotHomeTab, isBotSideChatTab } from '../../../../../shared/bots/bot-home-tab'
import {
  botHomeOfSession,
  botSharePersonName,
  isOwnBotHome
} from '../../../../../shared/bots/bot-home-of'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useBotHomeRuleApplies } from '@/lib/bot-host-status'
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
  dropIndicator: DropIndicator
  includeTopTabBorder: boolean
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
  dropIndicator,
  includeTopTabBorder,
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
  const chatNaming = useStructuredChatTabNaming(
    item.type === 'agent-session' ? item.data : undefined
  )
  const namingFailure = useStructuredChatTabNamingFailure(
    item.type === 'agent-session' ? item.data : undefined
  )
  const bot = useBotForChatTab(
    worktreeId,
    item.type === 'agent-session' ? item.data.executionHostId : undefined
  )
  // `bot` is the tab's own host's, or for a tab saved without a host the local bot once this app's
  // records own the workspace; the session then names its Home, as the close command tests it.
  const isBotChat = item.type === 'agent-session' && isBotHomeTab(item.data, bot)
  const homeRule = useBotHomeRuleApplies(bot)
  const ownHome = item.type === 'agent-session' && isOwnBotHome(bot, item.data.entityId)
  const teammateOf =
    item.type === 'agent-session' && bot && !ownHome
      ? botHomeOfSession(bot, item.data.entityId)
      : null
  const teammateName =
    bot && teammateOf && teammateOf !== 'owner'
      ? botSharePersonName(bot, teammateOf.accountId)
      : null
  const sharedHost = useSharedBotHostOf(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  // Only the viewer's own Home is retitled here; a teammate's comes titled from the host's records.
  const conversationName =
    ownHome && chatNaming.name === 'Home' ? t('bots.tabs.homeTitle', 'Home') : chatNaming.name
  const ruledHome = useAppStore((state) => state.workspaceSessionReady && homeRule && ownHome)
  const ruledSideChat = useAppStore(
    (state) =>
      homeRule &&
      item.type === 'agent-session' &&
      isBotSideChatTab(item.data, bot, hostlessChatsAreLocal(state, worktreeId))
  )
  const roomMembers = useBotGroupTabMembers(item.type === 'room' ? item.data.entityId : null)
  // A room is unread while one of its own members' replies is; a sibling thread's stays on that tab.
  const roomUnread = useAppStore(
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
  const dragData: TabDragItemData = {
    kind: 'tab',
    worktreeId,
    groupId,
    unifiedTabId: item.unifiedTabId,
    visibleTabId: item.id,
    tabType: item.type,
    label: getTabDragLabel(item, generatedTabTitlesEnabled, conversationName, t),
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
    dropIndicator,
    includeTopTabBorder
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
  if (item.type === 'terminal') {
    return (
      <TerminalSortableTab
        {...sortableTabProps}
        tab={resolveTerminalItemTab(item.data, generatedTabTitlesEnabled)}
        canToggleViewMode={canToggleViewMode}
        isChatView={isChatView}
        onToggleViewMode={viewModeTabId ? () => actions.toggleViewMode(viewModeTabId) : undefined}
        isExpanded={isExpanded}
        onActivate={actions.activateTerminal}
        onToggleExpand={actions.togglePaneExpand}
      />
    )
  }
  if (item.type === 'agent-session') {
    const nativeChat = { sessionId: item.data.entityId, agent: item.data.agentSessionAgent }
    const chatTab = item.data
    const forkSourceId = chatNaming.forkSourceId
    const fork = forkSourceId
      ? {
          markedTitle: forkMarkedNameText(
            t,
            chatTab.customLabel ??
              stripLeadingAgentTitleDecoration(conversationName ?? chatTab.label)
          ),
          describeSource: () =>
            forkSourceTooltipText(
              t,
              readStructuredChatSessionNamingOnTabHost(
                chatTab,
                forkSourceId,
                useAppStore.getState()
              ),
              defaultAgentChatLabel(chatTab.agentSessionAgent)
            )
        }
      : undefined
    return (
      <SortableTab
        {...sortableTabProps}
        tab={{
          id: item.id,
          worktreeId,
          title: conversationName ?? item.data.label,
          customTitle: item.data.customLabel,
          color: item.data.color
        }}
        // Why: a chat records its provider, so its title or turn state must never re-identify it.
        agent={agentTypeToIconAgent(nativeChat.agent)}
        isExpanded={false}
        onActivate={actions.activateAgentSession}
        onToggleExpand={() => {}}
        canSplitTerminal={false}
        nativeChat={nativeChat}
        // A tab the user named does not show the generated name, so neither does its failure.
        namingFailure={item.data.customLabel ? null : namingFailure}
        fork={fork}
        closable={!isBotChat}
        sizing={isBotChat ? 'content' : 'terminal'}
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
  if (item.type === 'room') {
    return (
      <SortableTab
        {...sortableTabProps}
        tab={{
          id: item.id,
          worktreeId,
          title: item.data.label,
          customTitle: item.data.customLabel,
          color: item.data.color
        }}
        agent={null}
        isExpanded={false}
        onActivate={actions.activateAgentSession}
        onToggleExpand={() => {}}
        canSplitTerminal={false}
        // A room's name is its group's or its thread's, kept on the group's host, not on this tab.
        onSetCustomTitle={(_tabId, name) => {
          renameBotGroupRoom(
            item.data.entityId,
            name,
            item.data.customLabel ?? item.data.label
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
    onCloseOthers: () => actions.closeOthers(item.id),
    onCloseToRight: () => actions.closeToRight(item.id),
    onCloseToLeft: () => actions.closeToLeft(item.id)
  }
  if (item.type === 'browser') {
    return (
      <BrowserTab
        {...shared}
        {...closeScope}
        tab={item.data}
        onActivate={() => actions.activateBrowserTab(item.id)}
        onClose={() => actions.closeBrowserTab(item.id)}
        onDuplicate={
          canDuplicate ? () => actions.duplicateBrowserTab(item.id, item.unifiedTabId) : undefined
        }
      />
    )
  }
  const fileTabProps = {
    ...shared,
    ...closeScope,
    gitStatus,
    onActivate: () => actions.activateFile(item.id),
    onClose: () => actions.closeFile(item.id),
    onCloseAll: actions.closeAllFiles
  }
  if (item.type === 'simulator') {
    const simulatorLabel = formatSimulatorTabLabel(item.data.label, t)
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
      file={item.data}
      onMakePermanent={() => actions.makePreviewFilePermanent(item.data.id, item.data.tabId)}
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
