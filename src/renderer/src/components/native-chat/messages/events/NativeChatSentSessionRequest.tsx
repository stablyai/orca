import { Send } from 'lucide-react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { translate } from '@/i18n/i18n'
import {
  BOT_REQUEST_CARD_COPY,
  sentRequestHeading
} from '../../../../../../shared/bots/requests/bot-request-card-view'
import type { SentSessionRequest } from '../../../../../../shared/native-chat/transcript/events/sent-session-request'
import { NativeChatEventRow } from './NativeChatEventRow'
import { NATIVE_CHAT_INLINE_NAME, NATIVE_CHAT_ROW_SHARE } from './native-chat-inline-chip'

export const REQUEST_ICON = (
  <Send
    aria-hidden
    className="size-3.5 text-[color-mix(in_srgb,var(--chat-foreground-faint)_72%,var(--chat-canvas))] dark:text-[color-mix(in_srgb,var(--chat-foreground-faint)_62%,var(--chat-canvas))]"
  />
)

export const sentRequestCopy = {
  asked: () => translate('components.native-chat.botRequest.asked', BOT_REQUEST_CARD_COPY.asked),
  handedTo: () =>
    translate('components.native-chat.botRequest.handedTo', BOT_REQUEST_CARD_COPY.handedTo)
}

export function NativeChatRequestSubject({
  subject
}: {
  subject: string
}): React.JSX.Element | null {
  return subject ? (
    <span className={NATIVE_CHAT_ROW_SHARE} title={subject}>
      · {subject}
    </span>
  ) : null
}

export function NativeChatSentSessionRequest({
  card,
  timestamp
}: {
  card: SentSessionRequest
  timestamp: number | null
}): React.JSX.Element {
  useUiLanguageRevision()
  const { recipient, subject, purpose } = card
  const heading = sentRequestCopy[sentRequestHeading(purpose)]()
  return (
    <NativeChatEventRow icon={REQUEST_ICON} timestamp={timestamp}>
      <span className="shrink-0">{heading}</span>
      <span className={NATIVE_CHAT_INLINE_NAME} title={recipient}>
        {recipient}
      </span>
      <NativeChatRequestSubject subject={subject} />
    </NativeChatEventRow>
  )
}
