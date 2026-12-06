import { X } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { IconButton } from '../../../ui/components/IconButton'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'

export function MobileNativeChatSendErrorBanner({
  message,
  onDismiss
}: {
  message?: string | null
  /** Present for an error that stays until dismissed, such as a failed Continue. */
  onDismiss?: () => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!message) {
    return null
  }
  return (
    // This banner is the only channel for a send failure — announce it.
    <View
      className="items-center px-3 pb-1"
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
    >
      <View className="flex-row items-center gap-2">
        <Text variant="caption" weight="semibold" tone="danger" className="shrink">
          {message}
        </Text>
        {onDismiss ? (
          <IconButton
            icon={X}
            accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
            onPress={onDismiss}
          />
        ) : null}
      </View>
    </View>
  )
}
