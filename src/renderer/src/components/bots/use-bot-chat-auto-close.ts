// A bot chat's countdown as its host keeps it, and this window's part in it: while the chat is in front
// of a focused window the host pauses it (also while this window couldn't read it, so a missed countdown
// never closes a chat in use), and hears that its last reply was seen. Unsent messages hold from every
// open tab (BotChatDraftHolds), not only the one in front.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../shared/bot-types'
import {
  botChatAutoCloseHolds,
  readBotChatAutoCloseView,
  type BotChatAutoCloseView
} from '../../../../shared/bots/bot-chat-auto-close'
import { BOT_CHAT_RPC_OPTIONS, VIEW_HOLDER, useBotChatHoldLease } from './bot-chat-hold-lease'

/** Past each whole minute left, so the text has turned over. */
const MINUTE_TURN_SLACK_MS = 50

/** A reply's notices come in a burst; one seen per burst. */
const SEEN_AFTER_NOTICE_MS = 1_000

function subscribeWindowFocus(listener: () => void): () => void {
  window.addEventListener('focus', listener)
  window.addEventListener('blur', listener)
  return () => {
    window.removeEventListener('focus', listener)
    window.removeEventListener('blur', listener)
  }
}

const readWindowFocus = (): boolean => document.hasFocus()

type Answer = { autoClose?: unknown }

export function useBotChatAutoClose(
  bot: Bot | null,
  sessionId: string,
  isVisible: boolean
): {
  view: BotChatAutoCloseView | null
  now: number
  keepOpen: () => void
  closeNow: () => void
} {
  const [view, setView] = useState<BotChatAutoCloseView | null>(null)
  // Unknown until the host answers, and again after a read fails.
  const [viewKnown, setViewKnown] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const call = useCallback(
    (method: string, extra?: Record<string, unknown>) => {
      if (!botId || !hostId) {
        return
      }
      void callBotRpc<Answer>({ hostId }, method, { sessionId, ...extra }, BOT_CHAT_RPC_OPTIONS)
        .then((answer) => {
          setView(readBotChatAutoCloseView(answer?.autoClose))
          setViewKnown(true)
        })
        .catch(() => setViewKnown(false))
    },
    [botId, hostId, sessionId]
  )

  useEffect(() => {
    if (!botId || !hostId) {
      setView(null)
      setViewKnown(false)
      return
    }
    call('bots.chat.autoClose')
    return onBotsChanged(() => call('bots.chat.autoClose'), hostId, {
      botId,
      kinds: ['chats']
    })
  }, [botId, hostId, call])

  const closesAt = view?.phase === 'counting' ? view.closesAt : null
  useEffect(() => {
    if (closesAt === null) {
      return
    }
    // The text changes only as each whole minute left passes, and not at all in the last one.
    let timer: ReturnType<typeof setTimeout> | undefined
    const turn = (): void => {
      const current = Date.now()
      setNow(current)
      const left = closesAt - current
      if (left > 60_000) {
        timer = setTimeout(turn, (left % 60_000 || 60_000) + MINUTE_TURN_SLACK_MS)
      }
    }
    turn()
    return () => clearTimeout(timer)
  }, [closesAt])

  const focused = useSyncExternalStore(subscribeWindowFocus, readWindowFocus)
  const holding =
    bot !== null && botChatAutoCloseHolds({ view, viewKnown, visible: isVisible, focused })
  useBotChatHoldLease(hostId, sessionId, VIEW_HOLDER, holding)

  // In front of a focused window, what the chat shows is seen: once when it comes in front, and after
  // each change while it stays there (a reply that lands while the owner watches).
  const showing = bot !== null && isVisible && focused
  useEffect(() => {
    if (!showing || !botId || !hostId) {
      return
    }
    const seen = (): void =>
      void callBotRpc({ hostId }, 'bots.chat.seen', { sessionId }, BOT_CHAT_RPC_OPTIONS).catch(
        () => undefined
      )
    seen()
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = onBotsChanged(
      () => {
        clearTimeout(timer)
        timer = setTimeout(seen, SEEN_AFTER_NOTICE_MS)
      },
      hostId,
      { botId, kinds: ['chats', 'status'] }
    )
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [showing, botId, hostId, sessionId])

  return {
    view,
    now,
    keepOpen: () => call('bots.chat.keepOpen'),
    closeNow: () => call('bots.chat.closeNow', { holder: VIEW_HOLDER })
  }
}
