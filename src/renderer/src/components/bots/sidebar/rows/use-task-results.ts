import { useEffect, useReducer, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotChatTree } from '../../chat-tree/use-bot-chat-tree'
import type { State } from './chat-navigation'

export function useTaskResults(bot: Bot, tree: BotChatTree, excluded: Set<string>) {
  const [check, setCheck] = useState({ results: new Map<string, State>(), failed: false })
  const [attempt, retry] = useReducer((n: number) => n + 1, 0)
  const pending = JSON.stringify(
    tree.chats
      .filter((c) => !c.closed && !excluded.has(c.chatId) && c.unread && c.live === 'idle')
      .map((c) => [c.chatId, c.liveSessionId ?? c.chatId, c.turnDone?.at ?? c.lastActiveAt])
  )
  const { hostId } = bot
  useEffect(() => {
    let stale = false
    async function read() {
      const next = new Map<string, State>()
      let failed = false
      const requests: [string, string, number][] = JSON.parse(pending)
      for (const [id, sessionId, at] of requests) {
        if (stale) {
          return
        }
        try {
          const reply = await callBotRpc({ hostId }, 'agentSession.history', {
            sessionId,
            direction: 'tail',
            limit: 1
          })
          if (!reply.ok) {
            failed = true
            continue
          }
          const turn = reply.page.latestTurn?.turn
          if (turn?.state === 'completed' && turn.outcome === 'success') {
            next.set(`${id}/${sessionId}/${at}`, 'completed')
          }
          if (turn?.outcome === 'failure') {
            next.set(`${id}/${sessionId}/${at}`, 'failed')
          }
        } catch (error) {
          failed = true
          console.warn('[bots] Could not verify unread turn', error)
        }
      }
      if (!stale) {
        setCheck({ results: next, failed })
      }
    }
    void read()
    return () => {
      stale = true
    }
  }, [hostId, pending, attempt])
  return { ...check, retry }
}
