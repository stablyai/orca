import { MessageSquareText } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'
import {
  parsePullRequestReviewItemId,
  pullRequestReviewUrl,
  type PullRequestReviewIdentity
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-review'
import { NativeChatEventRow } from '../events/NativeChatEventRow'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { NativeChatPullRequestLinesHideButton } from './NativeChatPullRequestEventLine'

function useLead(review: PullRequestReviewIdentity): string {
  const t = useTranslate()
  const values = { reviewer: review.reviewer }
  if (review.verdict === 'approved') {
    return t('components.native-chat.reviewLine.approvedLead', '{{reviewer}} approved', values)
  }
  return review.verdict === 'changes_requested'
    ? t(
        'components.native-chat.reviewLine.changesLead',
        '{{reviewer}} requested changes on',
        values
      )
    : t('components.native-chat.reviewLine.commentedLead', '{{reviewer}} commented on', values)
}

/** "octocat requested changes on orca#3 · 6 comments": one row per review submitted on a chat's PR. */
export function NativeChatPullRequestReviewLine({
  block,
  messageId,
  timestamp = null
}: {
  block: NativeChatTextBlock
  messageId?: string
  timestamp?: number | null
}): React.JSX.Element {
  const review = messageId ? parsePullRequestReviewItemId(messageId) : null
  return (
    <NativeChatEventRow
      icon={<MessageSquareText aria-hidden className="size-3.5" />}
      badge={block.tone === 'failure' ? 'failed' : null}
      timestamp={timestamp}
      action={<NativeChatPullRequestLinesHideButton />}
    >
      {review ? <ReviewText review={review} /> : block.text}
    </NativeChatEventRow>
  )
}

function ReviewText({ review }: { review: PullRequestReviewIdentity }): React.JSX.Element {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const href = pullRequestReviewUrl(review)
  const lead = useLead(review)
  return (
    <a
      href={href}
      onClick={(event) => onLinkClick?.(event, href)}
      className="block min-w-0 truncate rounded-sm text-chat-foreground-faint underline-offset-2 hover:text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {lead} <span className="text-chat-foreground">{`${review.repo}#${review.number}`}</span>
      {review.comments > 0
        ? ` · ${t('components.native-chat.reviewLine.comments', '{{count}} comments', {
            count: review.comments,
            defaultValue_one: '{{count}} comment'
          })}`
        : null}
    </a>
  )
}
