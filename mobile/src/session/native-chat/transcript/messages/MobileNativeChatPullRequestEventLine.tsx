import { useContext } from 'react'
import { Text as Span } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { GitPullRequest } from 'lucide-react-native'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  parsePullRequestEventItemId,
  pullRequestEventCommitUrl,
  pullRequestEventPullRequestUrl,
  pullRequestEventShortSha
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-event'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { zoomedText } from './mobile-native-chat-message-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatEventName, MobileNativeChatEventRow } from './MobileNativeChatEventRow'

/** "CI failing on orca#3 at 8d5f74b": a status row per finished CI result, without the desktop's Hide
 *  button; the phone follows that setting. */
export function MobileNativeChatPullRequestEventLine({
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const openLink = useContext(MarkdownLinkHandlerContext)
  const event = parsePullRequestEventItemId(messageId)
  const failing = block.tone === 'failure'
  const lead = failing
    ? t('chat.ciResultLine.failingLead', 'CI failing on')
    : t('chat.ciResultLine.greenLead', 'CI green on')
  const pullRequestName = event ? `${event.repo}#${event.number}` : ''
  return (
    <MobileNativeChatEventRow
      icon={<Icon icon={GitPullRequest} size={16} color={colors.mutedForeground} />}
      badge={failing ? 'failed' : null}
      label={event ? `${lead} ${pullRequestName}` : block.text}
      timestamp={block.ciResultAt ?? timestamp}
      fontScale={fontScale}
      // Only the lead and PR name cut short, so the commit link always stays reachable.
      action={
        event ? (
          <Text variant="footnote" tone="muted" style={zoomedText('footnote', fontScale)}>
            {t('chat.ciResultLine.at', 'at')}{' '}
            <Span
              accessibilityRole="link"
              className="underline"
              onPress={() => openLink(pullRequestEventCommitUrl(event))}
              onLongPress={onLongPress}
            >
              {pullRequestEventShortSha(event.headSha)}
            </Span>
          </Text>
        ) : null
      }
    >
      {event ? (
        <Span
          accessibilityRole="link"
          onPress={() => openLink(pullRequestEventPullRequestUrl(event))}
          onLongPress={onLongPress}
        >
          {lead} <MobileNativeChatEventName>{pullRequestName}</MobileNativeChatEventName>
        </Span>
      ) : (
        block.text
      )}
    </MobileNativeChatEventRow>
  )
}
