import { GitPullRequest } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { parsePullRequestBotPost } from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-bot-post'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { NativeChatEventRow } from '../events/NativeChatEventRow'

export function NativeChatPullRequestBotPostLine({
  text,
  messageId,
  timestamp
}: {
  text: string
  messageId?: string
  timestamp?: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const post = parsePullRequestBotPost(text, messageId)
  const label = post
    ? post.kind === 'review'
      ? t('components.native-chat.prBotPost.review', 'New review by {{author}} on {{pr}}', {
          author: post.author,
          pr: post.pr
        })
      : post.kind === 'inline comment'
        ? t(
            'components.native-chat.prBotPost.inlineComment',
            'New inline comment by {{author}} on {{pr}}',
            { author: post.author, pr: post.pr }
          )
        : t('components.native-chat.prBotPost.comment', 'New comment by {{author}} on {{pr}}', {
            author: post.author,
            pr: post.pr
          })
    : text
  return (
    <NativeChatEventRow
      icon={<GitPullRequest aria-hidden className="size-3.5" />}
      timestamp={timestamp}
    >
      {post ? (
        <a
          href={post.href}
          onClick={(event) => onLinkClick?.(event, post.href)}
          className="min-w-0 truncate rounded-sm text-chat-foreground underline underline-offset-2 hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </a>
      ) : (
        label
      )}
    </NativeChatEventRow>
  )
}
