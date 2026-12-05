import { useContext } from 'react'
import { Text } from 'react-native'
import { MessageSquareText } from 'lucide-react-native'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  parsePullRequestReviewItemId,
  pullRequestReviewUrl
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-review'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatEventName, MobileNativeChatEventRow } from './MobileNativeChatEventRow'

/** "octocat requested changes on orca#3 · 6 comments": one row per review submitted on a chat's PR. */
export function MobileNativeChatPullRequestReviewLine({
  block,
  messageId,
  timestamp,
  fontScale,
  onLongPress
}: {
  block: NativeChatTextBlock
  messageId: string
  timestamp: number | null
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openLink = useContext(MarkdownLinkHandlerContext)
  const review = parsePullRequestReviewItemId(messageId)
  const values = { reviewer: review?.reviewer ?? '' }
  const lead =
    review?.verdict === 'approved'
      ? t('chat.reviewLine.approvedLead', '{{reviewer}} approved', values)
      : review?.verdict === 'changes_requested'
        ? t('chat.reviewLine.changesLead', '{{reviewer}} requested changes on', values)
        : t('chat.reviewLine.commentedLead', '{{reviewer}} commented on', values)
  const name = review ? `${review.repo}#${review.number}` : ''
  const comments =
    review && review.comments > 0
      ? ` · ${t('chat.reviewLine.comments', '{{count}} comments', {
          count: review.comments,
          defaultValue_one: '{{count}} comment'
        })}`
      : ''
  return (
    <MobileNativeChatEventRow
      icon={<MessageSquareText size={14} color={colors.textMuted} strokeWidth={2} />}
      badge={block.tone === 'failure' ? 'failed' : null}
      label={review ? `${lead} ${name}${comments}` : block.text}
      timestamp={timestamp}
      fontScale={fontScale}
    >
      {review ? (
        <Text
          accessibilityRole="link"
          onPress={() => openLink(pullRequestReviewUrl(review))}
          onLongPress={onLongPress}
        >
          {lead} <MobileNativeChatEventName>{name}</MobileNativeChatEventName>
          {comments}
        </Text>
      ) : (
        block.text
      )}
    </MobileNativeChatEventRow>
  )
}
