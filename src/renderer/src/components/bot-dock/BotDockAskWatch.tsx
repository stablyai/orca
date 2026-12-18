// Finds what a waiting bot asks in its Home chat or a side chat, reads it as that chat's tab would
// (without marking it seen), and hands the dock's bridge the ask, a way to answer it, and its chat.
import { useEffect, useMemo } from 'react'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { BotDockAsk } from '../../../../shared/bots/bot-dock-snapshot'
import { botWaitingChats } from '../../../../shared/bots/bot-now'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { openBotSession } from '../bots/bot-session-open'
import { useBotChatTree } from '../bots/use-bot-chat-tree'
import { useBotSessionPrompt } from '../bots/use-bot-session-prompt'
import { botDockAsk, botDockAskResponse } from './bot-dock-ask'

/** Answers the ask with one choice, or opens the chat that asks it. */
export type BotDockAskActions = { answer: (optionId: string) => void; open: () => void }
export type BotDockAskReport = (
  botKey: string,
  ask: BotDockAsk | null,
  actions: BotDockAskActions | null
) => void

function SessionAskWatch({
  bot,
  botKey,
  sessionId,
  onAsk
}: {
  bot: Bot
  botKey: string
  sessionId: string
  onAsk: BotDockAskReport
}): null {
  const { prompt, respond } = useBotSessionPrompt(bot, sessionId)
  const ask = useMemo(() => (prompt ? botDockAsk(sessionId, prompt) : null), [prompt, sessionId])
  useEffect(() => {
    const actions =
      prompt === null
        ? null
        : {
            answer: (optionId: string): void => {
              const response = botDockAskResponse(prompt, optionId)
              if (response) {
                // A refused answer leaves the ask in place, so the dock offers it again.
                void respond(prompt, response).catch(() => {})
              }
            },
            // As the Needs you rows open it: Home's ask on Home, a side chat's in that chat.
            open: (): void =>
              sessionId === bot.chatSessionId
                ? void openBotHomeTab(bot)
                : openBotSession(bot, sessionId)
          }
    onAsk(botKey, ask, actions)
  }, [ask, prompt, respond, botKey, onAsk, bot, sessionId])
  useEffect(() => () => onAsk(botKey, null, null), [botKey, onAsk])
  return null
}

export function BotDockAskWatch({
  bot,
  botKey,
  onAsk
}: {
  bot: Bot
  botKey: string
  onAsk: BotDockAskReport
}): React.JSX.Element | null {
  const homeWaits = useAppStoreKey('agentStatusByPaneKey', (statuses) => {
    const status = bot.chatSessionId
      ? statuses.get(chatPaneKey(bot.chatSessionId))?.state
      : undefined
    return status === 'waiting' || status === 'blocked'
  })
  const { chats } = useBotChatTree(bot)
  const sideChat = useMemo(() => botWaitingChats(chats)[0]?.sessionId ?? null, [chats])
  const sessionId = homeWaits && bot.chatSessionId ? bot.chatSessionId : sideChat
  useEffect(() => {
    if (!sessionId) {
      onAsk(botKey, null, null)
    }
  }, [sessionId, botKey, onAsk])
  return sessionId ? (
    <SessionAskWatch
      key={sessionId}
      bot={bot}
      botKey={botKey}
      sessionId={sessionId}
      onAsk={onAsk}
    />
  ) : null
}
