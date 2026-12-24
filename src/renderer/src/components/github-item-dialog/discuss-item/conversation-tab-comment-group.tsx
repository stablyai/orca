import React from 'react'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from '@/components/ui/accordion'
import { HiddenCommentFold } from '@/components/github/HiddenCommentFold'
import {
  getPRCommentGroupCount,
  getPRCommentGroupId,
  getPRCommentGroupRoot,
  isResolvedPRCommentGroup,
  type PRCommentGroup
} from '../../../../../shared/source-control/review-comments/pr-comment-groups'
import { useTranslate } from '@/i18n/use-translate'
import {
  ConversationTabCommentCard,
  type ConversationTabCommentCardProps
} from './conversation-tab-comment-card'

export function ConversationTabCommentGroup({
  group,
  resolvedReplyingTo,
  ...commentCardProps
}: { group: PRCommentGroup; resolvedReplyingTo: number | null } & Omit<
  ConversationTabCommentCardProps,
  'comment' | 'isReply' | 'isReplying'
>): React.JSX.Element {
  const t = useTranslate()
  const cards =
    group.kind === 'thread'
      ? [
          <ConversationTabCommentCard
            key={group.root.id}
            comment={group.root}
            isReplying={resolvedReplyingTo === group.root.id}
            {...commentCardProps}
          />,
          ...group.replies.map((reply) => (
            <ConversationTabCommentCard
              key={reply.id}
              comment={reply}
              isReplying={resolvedReplyingTo === reply.id}
              isReply
              {...commentCardProps}
            />
          ))
        ]
      : [
          <ConversationTabCommentCard
            key={group.comment.id}
            comment={group.comment}
            isReplying={resolvedReplyingTo === group.comment.id}
            {...commentCardProps}
          />
        ]

  const root = getPRCommentGroupRoot(group)
  if (root.hiddenReason) {
    return (
      <HiddenCommentFold hiddenReason={root.hiddenReason} author={root.author}>
        {cards}
      </HiddenCommentFold>
    )
  }
  if (!isResolvedPRCommentGroup(group)) {
    return <div className="flex min-w-0 flex-col gap-3">{cards}</div>
  }

  const count = getPRCommentGroupCount(group)
  return (
    <Accordion type="single" collapsible>
      <AccordionItem
        value={getPRCommentGroupId(group)}
        className="rounded-lg border border-border/40 bg-card/40"
      >
        <AccordionTrigger className="px-3 py-2 text-[13px] text-muted-foreground hover:bg-accent/30">
          <span className="min-w-0 truncate">
            {group.kind === 'thread'
              ? t(
                  'auto.components.GitHubItemDialog.resolvedThreadBy',
                  'Resolved thread by {{author}}',
                  {
                    author: root.author
                  }
                )
              : t(
                  'auto.components.GitHubItemDialog.resolvedCommentBy',
                  'Resolved comment by {{author}}',
                  {
                    author: root.author
                  }
                )}
            {count > 1 ? ` (${count})` : ''}
          </span>
        </AccordionTrigger>
        <AccordionContent className="flex min-w-0 flex-col gap-3 px-3 pb-3 pt-0">
          {cards}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
