import { Pressable, Text, View } from 'react-native'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { stylesSheet } from '../mobile-tasks-legacy-styles'

type TaskBannerAction = { label: string; onPress: () => void }

/** One line above rows or details that stay up. */
export function TaskBanner({
  message,
  action,
  tone = 'attention'
}: {
  message: string
  action?: TaskBannerAction
  tone?: 'attention' | 'error'
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.sourceErrorBanner}>
      <Text
        style={[
          tone === 'error' ? styles.errorText : styles.sourceErrorText,
          styles.sourceErrorCopy
        ]}
      >
        {message}
      </Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.sourceErrorRetry, pressed && pressedStyle]}
          onPress={action.onPress}
        >
          <Text style={styles.sourceErrorRetryText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** A failure, with Retry where asking again can help. */
export function TaskErrorBanner({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const t = useMobileTranslation()
  return (
    <TaskBanner
      tone="error"
      message={describeLoadError(error, t).message}
      action={onRetry && { label: t('common.retry', 'Retry'), onPress: onRetry }}
    />
  )
}
