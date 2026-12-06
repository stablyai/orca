import { readApprovalUrl } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import type {
  AgentJournalApprovalItem,
  AgentJournalUrlApprovalSubject
} from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  canOpenExternalLink,
  openExternalLink
} from '../../../../platform/external-links/external-link'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text } from '../../../../ui/components/Text'
import { cn, Pressable, Text as CssText, View } from '../../../../ui/primitives'
import { textStyles } from '../../../../ui/theme/tokens'
import { scaledType } from '../../transcript/messages/mobile-native-chat-message-styles'

// The transcript scales its text with the chat's own text size, so sizes are Paper's styles times that.
const { caption, body } = textStyles
const CARD_CLASS = 'gap-1 rounded-lg border-[0.5px] border-separator bg-card'

/** Whether this device can open the page; when it can't, Open must not tell the agent it did. */
export function canOpenUrlRequestPage(url: string): boolean {
  const target = readApprovalUrl(url)
  return target !== null && canOpenExternalLink(target.href)
}

/** Opens only in the system browser, outside anything Orca or an agent can read. */
export function openUrlRequestPage(url: string): void {
  const target = readApprovalUrl(url)
  if (target) {
    openExternalLink(target.href)
  }
}

/** Where the page goes: its host to judge it by, then the whole link. */
export function MobileNativeChatUrlTarget({ url }: { url: string }): React.JSX.Element | null {
  const target = readApprovalUrl(url)
  if (!target) {
    return null
  }
  return (
    <View testID="native-chat-url-target" className="gap-1">
      <Text variant="mono" numberOfLines={1}>
        {target.host}
      </Text>
      <CssText selectable className="font-mono text-caption text-muted-foreground">
        {target.href}
      </CssText>
    </View>
  )
}

/** An opened URL request in the transcript: waiting on the agent, or finished. */
export function MobileNativeChatUrlRequestReceipt({
  body: item,
  subject,
  finished,
  fontScale
}: {
  body: AgentJournalApprovalItem
  subject: AgentJournalUrlApprovalSubject
  finished: boolean
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const meta = scaledType(caption.fontSize, fontScale, caption.lineHeight - caption.fontSize)
  const bodySize = scaledType(body.fontSize, fontScale, body.lineHeight - body.fontSize)
  if (finished) {
    return (
      <View testID="native-chat-url-finished" className={cn(CARD_CLASS, 'px-3 py-2')}>
        <CssText className="text-muted-foreground" style={meta} numberOfLines={1}>
          {item.description
            ? t('chat.urlRequest.finishedWith', 'Sign-in finished · {{message}}', {
                message: item.description
              })
            : t('chat.urlRequest.finished', 'Sign-in finished')}
        </CssText>
      </View>
    )
  }
  const target = readApprovalUrl(subject.url)
  return (
    <View testID="native-chat-url-opened" className={cn(CARD_CLASS, 'p-3')}>
      <CssText className="font-semibold text-foreground" style={bodySize}>
        {t('chat.urlRequest.title', 'Sign-in requested')}
      </CssText>
      {item.description ? (
        <CssText className="text-muted-foreground" style={bodySize}>
          {item.description}
        </CssText>
      ) : null}
      {target ? (
        <CssText className="font-mono text-muted-foreground" style={meta} numberOfLines={1}>
          {target.host}
        </CssText>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-2">
        <CssText className="text-muted-foreground" style={meta}>
          {t('chat.urlRequest.opened', 'Opened the sign-in page in your browser.')}
        </CssText>
        {target ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => openUrlRequestPage(target.href)}
            className="rounded-md px-2 py-1 active:opacity-85"
          >
            <CssText className="font-semibold text-foreground" style={meta}>
              {t('chat.urlRequest.openAgain', 'Open again')}
            </CssText>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
