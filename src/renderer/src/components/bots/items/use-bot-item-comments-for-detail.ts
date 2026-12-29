import { useEffect, useRef, useState, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotItemPendingComments } from '#shared/bots/items/bot-item-pending-comments'
import { botItemRefreshCursor } from '#shared/bots/items/bot-item-schema'
import {
  botItemHostWaitingAsk,
  botItemWaitingAsk
} from '#shared/bots/items/bot-item-question-answers'
import { rereadBotItemView, type BotItemViewRead } from './use-bot-item-view'
import {
  botItemCommentDraftScope,
  useBotItemCommentDraftEmpty
} from './comments/bot-item-comment-draft'
import {
  useBotItemPendingComments,
  type BotItemPendingCommentAttachSession
} from './comments/use-bot-item-pending-comments'

export function useBotItemCommentsForDetail({
  viewBot,
  item,
  view,
  offline,
  deleted,
  pane,
  onReturnAfterAnswer,
  attachSession
}: {
  viewBot: Bot
  item: BotItem
  view: BotItemViewRead
  offline: boolean
  deleted: boolean
  pane: RefObject<HTMLDivElement | null>
  onReturnAfterAnswer?: () => void
  attachSession?: BotItemPendingCommentAttachSession | null
}): BotItemPendingComments {
  const [answerReceipt, setAnswerReceipt] = useState<{ eventId: string; pendingId: string } | null>(
    null
  )
  const consumedAnswer = useRef<string | null>(null)
  const needsReconnectRead = useRef(false)
  const draftEmpty = useBotItemCommentDraftEmpty(botItemCommentDraftScope(viewBot, item.uid))
  const answerPosted = useLatestHandler((eventId: string, pendingId: string) => {
    if (onReturnAfterAnswer) {
      setAnswerReceipt({ eventId, pendingId })
      rereadBotItemView(viewBot, item.uid)
    }
  })
  const pending = useBotItemPendingComments(
    viewBot,
    item.uid,
    view.events,
    attachSession,
    onReturnAfterAnswer ? answerPosted : undefined
  )
  useEffect(() => {
    // Events can arrive before the item snapshot catches up to the answer.
    if (!answerReceipt || consumedAnswer.current === answerReceipt.eventId) {
      return
    }
    const focused = document.activeElement
    const itemPane = pane.current?.closest('[data-bot-item-pane]') ?? pane.current
    if (
      !onReturnAfterAnswer ||
      deleted ||
      !draftEmpty ||
      (focused && focused !== document.body && !itemPane?.contains(focused))
    ) {
      consumedAnswer.current = answerReceipt.eventId
      return
    }
    // An old read can confirm the answer while offline and miss a newer question on the host.
    if (offline) {
      needsReconnectRead.current = true
      return
    }
    if (needsReconnectRead.current) {
      needsReconnectRead.current = false
      view.retry()
      return
    }
    if (
      !view.refreshed ||
      view.failed ||
      !view.eventsRead ||
      botItemRefreshCursor(item, view.events) ||
      !view.events.some((event) => event.id === answerReceipt.eventId) ||
      pending.shown.length > 0
    ) {
      return
    }
    consumedAnswer.current = answerReceipt.eventId
    if (
      item.status !== 'needs_you' &&
      !botItemHostWaitingAsk(item) &&
      !botItemWaitingAsk(item, view.events)
    ) {
      onReturnAfterAnswer()
    }
  }, [
    answerReceipt,
    onReturnAfterAnswer,
    view,
    item,
    pending.shown,
    offline,
    deleted,
    draftEmpty,
    pane
  ])
  return pending
}
