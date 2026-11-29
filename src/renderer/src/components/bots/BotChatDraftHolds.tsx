// Every open bot chat tab with an unsent message holds its chat open on the chat's own host, whether
// or not the tab is in front or its pane is mounted: switching tabs never lets a draft's chat close.
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  DRAFT_HOLDER,
  botForChatTab,
  useBotChatHoldLease,
  useHasUnsentMessage
} from './bot-chat-hold-lease'

function BotChatDraftHold({ bot, sessionId }: { bot: Bot; sessionId: string }): null {
  const unsent = useHasUnsentMessage(sessionId)
  useBotChatHoldLease(bot.hostId, sessionId, DRAFT_HOLDER, unsent)
  return null
}

export function BotChatDraftHolds(): React.JSX.Element | null {
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const homes = useMemo(
    () => [...new Set(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))],
    [bots]
  )
  // Host and session per open chat tab in a bot's home, as strings so an unrelated store write keeps them.
  const chats = useAppStore(
    useShallow((state) =>
      homes.flatMap((home) =>
        (state.unifiedTabsByWorktree[home] ?? []).flatMap((tab) => {
          const bot = isStructuredTab(tab) ? botForChatTab(state, bots, tab) : null
          // Home never closes itself.
          return bot && bot.chatSessionId !== tab.entityId
            ? [`${bot.hostId}\u0000${tab.entityId}`]
            : []
        })
      )
    )
  )
  if (!enabled || chats.length === 0) {
    return null
  }
  return (
    <>
      {chats.map((chat) => {
        const cut = chat.indexOf('\u0000')
        const bot = bots.find((entry) => entry.hostId === chat.slice(0, cut))
        return bot ? (
          <BotChatDraftHold key={chat} bot={bot} sessionId={chat.slice(cut + 1)} />
        ) : null
      })}
    </>
  )
}
