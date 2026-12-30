import type { ComponentProps } from 'react'
import type { BotItemPendingComments } from '../../../../src/shared/bots/items/bot-item-pending-comments'
import { botItemPendingCommentRow } from '../../../../src/shared/bots/items/bot-item-pending-comment-row'
import type { BotItemSentAnswers } from '../../../../src/shared/bots/items/use-bot-item-question-steps'
import { MobileBotItemCommentCard } from './MobileBotItemCommentCard'

type Card = ComponentProps<typeof MobileBotItemCommentCard>

/** Comments sent from the box that the item's read doesn't show yet, as sent. */
export function MobileBotItemPendingComments({
  pending,
  sent,
  quoteOf,
  ...card
}: Pick<Card, 'viewer' | 'item' | 'attachments' | 'botAvatar'> & {
  pending: Pick<BotItemPendingComments, 'shown' | 'retry' | 'discard'>
  /** Answers just posted as one comment. */
  sent: BotItemSentAnswers | null
  /** The question a comment answers, and the way to it, once the Activity holding it is read. */
  quoteOf?: (comment: BotItemPendingComments['shown'][number]) => {
    replyTo: Card['entry']['replyTo']
    onShow: (() => void) | null
  } | null
}) {
  return pending.shown.map((comment) => {
    const row = botItemPendingCommentRow(comment, { sent })
    const quote = quoteOf?.(comment)
    return (
      <MobileBotItemCommentCard
        key={comment.event.id}
        {...card}
        entry={quote ? { ...row.entry, replyTo: quote.replyTo } : row.entry}
        onShowQuestion={quote?.onShow}
        notice={row.notice}
        onRetry={() => pending.retry(comment.event.id)}
        onDiscard={() => pending.discard(comment.event.id)}
      />
    )
  })
}
