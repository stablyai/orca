// Finds what a waiting bot asks in its Home chat or a side chat, reads it as that chat's tab would
// (without marking it seen), and hands the dock's bridge the ask and a way to answer it.
import { useEffect, useMemo } from 'react'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { BotDockAsk } from '../../../../shared/bots/bot-dock-snapshot'
import { botWaitingChats } from '../../../../shared/bots/bot-now'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { useBotChatTree } from '../bots/use-bot-chat-tree'
import { useBotSessionPrompt } from '../bots/use-bot-session-prompt'
import { botDockAsk, botDockAskResponse } from './bot-dock-ask'

export type BotDockAnswerer = (optionId: string) => void
export type BotDockAskReport = (
  botKey: string,
  ask: BotDockAsk | null,
  answer: BotDockAnswerer | null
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
    const answer =
      prompt === null
        ? null
        : (optionId: string): void => {
            const response = botDockAskResponse(prompt, optionId)
            if (response) {
              // A refused answer leaves the ask in place, so the dock offers it again.
              void respond(prompt, response).catch(() => {})
            }
          }
    onAsk(botKey, ask, answer)
  }, [ask, prompt, respond, botKey, onAsk])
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
  const homeWaits = useAppStore((state) => {
    const status = bot.chatSessionId
      ? state.agentStatusByPaneKey.get(chatPaneKey(bot.chatSessionId))?.state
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
