import { useContext } from 'react'
import { StyleSheet, Text } from 'react-native'
import { GitPullRequest } from 'lucide-react-native'
import type { PullRequestBotPost } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-bot-post'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { EVENT_GLYPH_SIZE, MobileNativeChatEventRow } from './MobileNativeChatEventRow'

export function MobileNativeChatPullRequestBotPostLine({
  post,
  timestamp,
  fontScale,
  onLongPress
}: {
  post: PullRequestBotPost
  timestamp: number | null
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const openLink = useContext(MarkdownLinkHandlerContext)
  const values = { author: post.author, pr: post.pr }
  const label =
    post.kind === 'review'
      ? t('chat.prBotPost.review', 'New review by {{author}} on {{pr}}', values)
      : post.kind === 'inline comment'
        ? t('chat.prBotPost.inlineComment', 'New inline comment by {{author}} on {{pr}}', values)
        : t('chat.prBotPost.comment', 'New comment by {{author}} on {{pr}}', values)
  return (
    <MobileNativeChatEventRow
      icon={<GitPullRequest size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />}
      label={label}
      timestamp={timestamp}
      fontScale={fontScale}
    >
      <Text
        accessibilityRole="link"
        onPress={() => openLink(post.href)}
        onLongPress={onLongPress}
        style={styles.link}
      >
        {label}
      </Text>
    </MobileNativeChatEventRow>
  )
}

const styles = StyleSheet.create({ link: { textDecorationLine: 'underline' } })
