import { Text } from 'react-native'
import { Send } from 'lucide-react-native'
import {
  workerMailPreview,
  type WorkerMailReceipt
} from '../../../../../../src/shared/native-chat/transcript/events/worker-mail-receipt'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../messages/MobileNativeChatEventRow'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

export function MobileWorkerMailReceipt({
  card,
  cardId,
  timestamp,
  fontScale
}: {
  card: WorkerMailReceipt
  cardId: string
  timestamp: number | null
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const heading = card.relayed
    ? t('chat.workerMail.queued', 'Queued for')
    : t('chat.workerMail.sent', 'Sent to')
  const preview = workerMailPreview(card)
  const detail = card.body || card.subject
  return (
    <MobileNativeChatEventRow
      icon={<Send size={14} color={colors.textMuted} strokeWidth={2} />}
      timestamp={timestamp}
      fontScale={fontScale}
      label={[heading, card.recipient, card.type, preview].filter(Boolean).join(' · ')}
      disclosureKey={`worker-mail:${cardId}`}
      details={
        detail ? (
          <Text selectable style={[styles.body, scaledType(typography.bodySize, fontScale)]}>
            {detail}
            {card.truncated ? `\n${t('chat.workerMail.truncated', 'Message was truncated.')}` : ''}
          </Text>
        ) : null
      }
    >
      {heading} <MobileNativeChatEventName>{card.recipient}</MobileNativeChatEventName>
      {` · ${card.type}${preview ? ` · ${preview}` : ''}`}
    </MobileNativeChatEventRow>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({ body: { color: colors.textPrimary } }))
