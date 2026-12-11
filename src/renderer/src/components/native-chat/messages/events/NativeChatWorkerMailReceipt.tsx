import { useTranslate } from '@/i18n/use-translate'
import {
  workerMailPreview,
  type WorkerMailReceipt
} from '../../../../../../shared/native-chat/transcript/events/worker-mail-receipt'
import { NativeChatEventRow } from './NativeChatEventRow'
import { REQUEST_ICON } from './NativeChatSentSessionRequest'
import { NATIVE_CHAT_INLINE_NAME, NATIVE_CHAT_ROW_SHARE } from './native-chat-inline-chip'

export function NativeChatWorkerMailReceipt({
  card,
  cardId,
  timestamp
}: {
  card: WorkerMailReceipt
  cardId: string
  timestamp: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const preview = workerMailPreview(card)
  const detail = card.body || card.subject
  const heading = card.relayed
    ? t('components.native-chat.workerMail.queued', 'Queued for')
    : t('components.native-chat.workerMail.sent', 'Sent to')
  return (
    <NativeChatEventRow
      icon={REQUEST_ICON}
      timestamp={timestamp}
      label={[heading, card.recipient, card.type, preview].filter(Boolean).join(' · ')}
      disclosureKey={`worker-mail:${cardId}`}
      details={
        detail ? (
          <div className="whitespace-pre-wrap">
            {detail}
            {card.truncated ? (
              <p>{t('components.native-chat.workerMail.truncated', 'Message was truncated.')}</p>
            ) : null}
          </div>
        ) : null
      }
    >
      <span className="shrink-0">{heading}</span>
      <span className={NATIVE_CHAT_INLINE_NAME} title={card.recipient}>
        {card.recipient}
      </span>
      <span className={NATIVE_CHAT_ROW_SHARE}>· {card.type}</span>
      {preview ? <span className={NATIVE_CHAT_ROW_SHARE}>· {preview}</span> : null}
    </NativeChatEventRow>
  )
}
