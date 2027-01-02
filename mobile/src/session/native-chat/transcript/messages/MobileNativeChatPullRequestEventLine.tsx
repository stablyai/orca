import { useContext } from 'react'
import { Text, View } from 'react-native'
import { GitPullRequest } from 'lucide-react-native'
import type {
  NativeChatTextBlock,
  PullRequestEventGroupEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  formatPullRequestGroupNames,
  parsePullRequestEventItemId,
  pullRequestEventCommitUrl,
  pullRequestEventPullRequestUrl,
  pullRequestEventShortSha,
  summarizePullRequestEventGroup
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-event'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { chatRowType } from './mobile-native-chat-message-styles'
import {
  EVENT_GLYPH_SIZE,
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from './MobileNativeChatEventRow'

function MobilePullRequestEventGroupLine({
  entries,
  block,
  timestamp,
  fontScale,
  onLongPress
}: {
  entries: readonly PullRequestEventGroupEntry[]
  block: NativeChatTextBlock
  timestamp: number | null
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const summary = summarizePullRequestEventGroup(entries)
  const lead = summary.failing
    ? t('chat.ciResultLine.failingLead', 'CI failing on')
    : t('chat.ciResultLine.greenLead', 'CI green on')
  const countSuffix = t('chat.ciResultLine.resultsCount', '{{count}} results', {
    count: summary.totalCount,
    defaultValue_one: '{{count}} result'
  })
  const greenOthersSuffix =
    summary.failing && summary.greenPullRequests.length > 0
      ? t('chat.ciResultLine.greenCount', '{{count}} green', {
          count: summary.greenPullRequests.length
        })
      : null
  const primaryPullRequests = summary.failing
    ? summary.failingPullRequests
    : summary.greenPullRequests
  const names = formatPullRequestGroupNames(primaryPullRequests)
  const singlePullRequest = summary.pullRequests.length === 1 ? summary.pullRequests[0] : null
  const metaSuffix = greenOthersSuffix ? `${greenOthersSuffix} · ${countSuffix}` : countSuffix
  const mainLabel = singlePullRequest
    ? `${lead} ${singlePullRequest.event.repo}#${singlePullRequest.event.number} ${t('chat.ciResultLine.at', 'at')} ${pullRequestEventShortSha(singlePullRequest.event.headSha)}`
    : names
      ? `${lead} ${names}`
      : block.text
  const label = `${mainLabel} · ${metaSuffix}`
  return (
    <MobileNativeChatEventRow
      icon={<GitPullRequest size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />}
      badge={summary.failing ? 'failed' : 'passed'}
      label={label}
      sheetTitle={t('chat.ciResultLine.groupTitle', 'CI results')}
      sheetSubtitle={countSuffix}
      timestamp={block.ciResultAt ?? timestamp}
      fontScale={fontScale}
      onLongPress={onLongPress}
      action={<Text style={[styles.at, chatRowType(fontScale)]}>{`· ${metaSuffix}`}</Text>}
      details={
        <View style={styles.groupList}>
          {entries.map((entry) => (
            <MobileNativeChatPullRequestEventLine
              key={entry.messageId}
              block={entry.block}
              messageId={entry.messageId}
              timestamp={entry.timestamp}
              fontScale={fontScale}
            />
          ))}
        </View>
      }
    >
      {singlePullRequest ? (
        <>
          {lead}{' '}
          <MobileNativeChatEventName>
            {`${singlePullRequest.event.repo}#${singlePullRequest.event.number}`}
          </MobileNativeChatEventName>{' '}
          {t('chat.ciResultLine.at', 'at')}{' '}
          {pullRequestEventShortSha(singlePullRequest.event.headSha)}
        </>
      ) : names ? (
        <>
          {lead} <MobileNativeChatEventName>{names}</MobileNativeChatEventName>
        </>
      ) : (
        block.text
      )}
    </MobileNativeChatEventRow>
  )
}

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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openLink = useContext(MarkdownLinkHandlerContext)
  if (block.pullRequestEventGroup && block.pullRequestEventGroup.length > 1) {
    return (
      <MobilePullRequestEventGroupLine
        entries={block.pullRequestEventGroup}
        block={block}
        timestamp={timestamp}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }
  const event = parsePullRequestEventItemId(messageId)
  const failing = block.tone === 'failure'
  const lead = failing
    ? t('chat.ciResultLine.failingLead', 'CI failing on')
    : t('chat.ciResultLine.greenLead', 'CI green on')
  const pullRequestName = event ? `${event.repo}#${event.number}` : ''
  return (
    <MobileNativeChatEventRow
      icon={<GitPullRequest size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />}
      badge={failing ? 'failed' : 'passed'}
      label={event ? `${lead} ${pullRequestName}` : block.text}
      timestamp={block.ciResultAt ?? timestamp}
      fontScale={fontScale}
      // Only the lead and PR name cut short, so the commit link always stays reachable.
      action={
        event ? (
          <Text style={[styles.at, chatRowType(fontScale)]}>
            {t('chat.ciResultLine.at', 'at')}{' '}
            <Text
              accessibilityRole="link"
              style={styles.link}
              onPress={() => openLink(pullRequestEventCommitUrl(event))}
              onLongPress={onLongPress}
            >
              {pullRequestEventShortSha(event.headSha)}
            </Text>
          </Text>
        ) : null
      }
    >
      {event ? (
        <Text
          accessibilityRole="link"
          onPress={() => openLink(pullRequestEventPullRequestUrl(event))}
          onLongPress={onLongPress}
        >
          {lead} <MobileNativeChatEventName>{pullRequestName}</MobileNativeChatEventName>
        </Text>
      ) : (
        block.text
      )}
    </MobileNativeChatEventRow>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  at: { color: colors.textMuted },
  link: { textDecorationLine: 'underline' },
  groupList: { gap: spacing.xs }
}))
