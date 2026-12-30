import type { ComponentProps } from 'react'
import type { BotItemPendingComments } from '../../../../src/shared/bots/items/bot-item-pending-comments'
import { botItemPendingCommentRow } from '../../../../src/shared/bots/items/bot-item-pending-comment-row'
import type { BotItemSentAnswers } from '../../../../src/shared/bots/items/use-bot-item-question-steps'
import { MobileBotItemCommentCard } from './MobileBotItemCommentCard'

/** Comments sent from the box that the item's read doesn't show yet, as sent. */
export function MobileBotItemPendingComments({
  pending,
  sent,
  ...card
}: Pick<
  ComponentProps<typeof MobileBotItemCommentCard>,
  'viewer' | 'item' | 'attachments' | 'botAvatar'
> & {
  pending: Pick<BotItemPendingComments, 'shown' | 'retry' | 'discard'>
  /** Answers just posted as one comment. */
  sent: BotItemSentAnswers | null
}) {
  return pending.shown.map((comment) => {
    const row = botItemPendingCommentRow(comment, { sent })
    return (
      <MobileBotItemCommentCard
        key={comment.event.id}
        {...card}
        entry={row.entry}
        notice={row.notice}
        onRetry={() => pending.retry(comment.event.id)}
        onDiscard={() => pending.discard(comment.event.id)}
      />
    )
  })
}
