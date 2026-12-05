// Subscribes to live bot items for a bot's chat and filters open, unanswered questions.
// Tracks locally submitted answers so the pill count drops and the card advances immediately while
// the host's re-read lands (and restores the question if the send fails).
import { useCallback, useMemo, useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChangeKind } from '../../../../../shared/bots/bot-change-scope'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { useBotItems } from '@/components/bots/items/use-bot-items'
import { botChatOpenQuestionItems } from './bot-chat-open-questions'

const ITEMS_ONLY_KINDS: readonly BotChangeKind[] = ['items']

export type BotChatOpenQuestionsState = {
  items: readonly BotItem[]
  markAnswered: (uid: string, eventId: string) => void
  clearAnswered: (uid: string, eventId: string) => void
}

export function useBotChatOpenQuestions(bot: Bot | null): BotChatOpenQuestionsState {
  const { read } = useBotItems(bot, ITEMS_ONLY_KINDS, false)
  const now = useNow(60_000)
  const [answeredByUid, setAnsweredByUid] = useState<ReadonlyMap<string, string>>(() => new Map())

  const markAnswered = useCallback((uid: string, eventId: string) => {
    setAnsweredByUid((previous) => {
      if (previous.get(uid) === eventId) {
        return previous
      }
      const next = new Map(previous)
      next.set(uid, eventId)
      return next
    })
  }, [])

  const clearAnswered = useCallback((uid: string, eventId: string) => {
    setAnsweredByUid((previous) => {
      if (previous.get(uid) !== eventId) {
        return previous
      }
      const next = new Map(previous)
      next.delete(uid)
      return next
    })
  }, [])

  const readItems = read?.items
  const items = useMemo(() => {
    if (!bot || !readItems?.length) {
      return []
    }
    const open = botChatOpenQuestionItems(readItems, now)
    if (answeredByUid.size === 0) {
      return open
    }
    return open.filter((item) => {
      const answeredEventId = answeredByUid.get(item.uid)
      return answeredEventId === undefined || answeredEventId !== item.question?.eventId
    })
  }, [bot, readItems, now, answeredByUid])

  return { items, markAnswered, clearAnswered }
}
