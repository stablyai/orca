import { Webhook } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatEventRow } from '../events/NativeChatEventRow'

const LINE_CHARS = 80

/** What the person's own hook told the agent: one quiet line, longer words on click. */
export function NativeChatHookRow({
  reason,
  messageId,
  timestamp
}: {
  reason: string
  messageId?: string
  timestamp?: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const [first = ''] = reason.split('\n', 1)
  const line = t('components.native-chat.notices.hook', 'Hook: {{reason}}', { reason: first })
  return (
    <NativeChatEventRow
      icon={<Webhook aria-hidden className="size-3.5" />}
      label={line}
      timestamp={timestamp}
      details={
        reason.length > LINE_CHARS || first !== reason ? (
          <p className="whitespace-pre-wrap">{reason}</p>
        ) : undefined
      }
      disclosureKey={messageId && `hook:${messageId}`}
    >
      {line}
    </NativeChatEventRow>
  )
}
