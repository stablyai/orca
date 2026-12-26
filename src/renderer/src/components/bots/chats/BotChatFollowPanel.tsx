// The Chats tab's conversation for the middle selection, when that chat is not already the middle pane.
import { Activity, lazy, Suspense, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotSession, openWorkspaceChatRow } from './bot-session-open'
import { useBotOwnChatTree } from '../chat-tree/use-bot-chat-tree'
import { useBotChatFollow } from './use-bot-chat-follow'
import { BotChatRoomHomeContext } from './use-bot-chat-composer-room'
import { NativeChatComposerEditorOwner } from '@/components/native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '@/components/native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '@/components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'

const NativeChatView = lazy(() => import('@/components/native-chat/NativeChatView'))

type ChatMount = {
  tabId: string
  groupId: string
  sessionId: string
  agent: AgentType | ''
  owner: string
}

const EMPTY_MOUNT: ChatMount = {
  tabId: '',
  groupId: '',
  sessionId: '',
  agent: '',
  owner: ''
}

export default function BotChatFollowPanel(): React.JSX.Element | null {
  const t = useTranslate()
  const follow = useBotChatFollow()
  const panelChat = follow.owner
  const bots = useBots(panelChat !== null)
  const bot = panelChat
    ? (bots.find((item) => item.id === panelChat.botId && item.hostId === panelChat.hostId) ?? null)
    : null
  const tree = useBotOwnChatTree(bot)
  const chat = panelChat ? tree.chats.find((item) => item.chatId === panelChat.chatId) : undefined
  const homeKey = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const liveSessionId = chat?.liveSessionId ?? null
  const chatId = panelChat?.chatId ?? null
  const mounted = useAppStoreKey(
    'unifiedTabsByWorktree',
    useShallow((tabsByWorktree) => {
      if (!homeKey || !chatId) {
        return EMPTY_MOUNT
      }
      const tab = (tabsByWorktree[homeKey] ?? []).find(
        (item) =>
          item.contentType === 'agent-session' &&
          (item.entityId === chatId || item.entityId === liveSessionId)
      )
      if (!tab?.entityId) {
        return EMPTY_MOUNT
      }
      return {
        tabId: tab.id,
        groupId: tab.groupId,
        sessionId: tab.entityId,
        agent: tab.agentSessionAgent ?? '',
        owner: tab.executionHostId ?? ''
      }
    })
  )
  const sessionId = mounted.sessionId || liveSessionId || chatId || ''
  const title = chat?.title || t('bots.chatFollow.chat', 'Chat')
  const view = useMemo(() => {
    // A `run:` row names a terminal run, not a chat session, so Open reveals it instead.
    if (!bot || !homeKey || !sessionId || chat?.run) {
      return null
    }
    const agent: AgentType = mounted.agent || bot.agent
    const target = structuredAgentSessionTargetForHost(mounted.owner || bot.hostId)
    if (!target) {
      return null
    }
    const tabId = mounted.tabId || structuredAgentSessionTabId(sessionId)
    return {
      tabId,
      // Without a registered tab, view memory has no lifetime to write to, so the view keeps local state.
      registered: mounted.tabId !== '',
      groupId: mounted.groupId || undefined,
      sessionId,
      agent,
      target,
      worktreeId: homeKey,
      // Without a tab, the composer's `@` room needs the bot's Home and host named directly.
      roomHome: mounted.tabId ? null : { workspaceId: homeKey, hostId: bot.hostId },
      conversation: `${mounted.owner || bot.hostId}\u0000${sessionId}`
    }
  }, [bot, chat?.run, homeKey, mounted, sessionId])

  if (!panelChat) {
    return null
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2">
        <span className="min-w-0 flex-1 truncate px-1.5 text-xs font-medium">{title}</span>
        <Button variant="ghost" size="xs" onClick={follow.showList}>
          {t('bots.chatFollow.allChats', 'All chats')}
        </Button>
      </div>
      {view ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <NativeChatViewTabContext
            value={
              view.registered
                ? {
                    tabId: view.tabId,
                    worktreeId: view.worktreeId,
                    conversation: view.conversation
                  }
                : null
            }
          >
            {/* A tab-less view keeps local state, so a new chat needs a fresh instance. */}
            <NativeChatPaneLifetime
              key={view.registered ? undefined : view.conversation}
              isVisible
              shown
              conversationKey={view.conversation}
            >
              <NativeChatHostOutageOwner target={view.target}>
                <NativeChatComposerEditorOwner>
                  <ActivityPortalContainer visible>
                    <Activity mode="visible">
                      <Suspense fallback={null}>
                        <BotChatRoomHomeContext value={view.roomHome}>
                          <NativeChatView
                            mode="structured"
                            tabId={view.tabId}
                            groupId={view.groupId}
                            sessionId={view.sessionId}
                            agent={view.agent}
                            isVisible
                            isFocusedGroup={false}
                            target={view.target}
                          />
                        </BotChatRoomHomeContext>
                      </Suspense>
                    </Activity>
                  </ActivityPortalContainer>
                </NativeChatComposerEditorOwner>
              </NativeChatHostOutageOwner>
            </NativeChatPaneLifetime>
          </NativeChatViewTabContext>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2">
          <p className="text-xs text-muted-foreground">
            {t('bots.chatFollow.unavailable', "This chat can't be shown here.")}
          </p>
          {bot && sessionId ? (
            <Button
              variant="outline"
              size="xs"
              className="self-start"
              onClick={() =>
                chat ? openWorkspaceChatRow(bot, chat) : openBotSession(bot, sessionId)
              }
            >
              {t('bots.chatFollow.open', 'Open')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}
