import { Pressable, Text, View } from 'react-native'
import { MobileErrorLine } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { stylesSheet } from '../mobile-tasks-legacy-styles'

/** A failure above rows or details that stay up, with Retry where asking again can help. */
export function TaskErrorBanner({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.sourceErrorBanner}>
      <View style={styles.sourceErrorCopy}>
        <MobileErrorLine error={error} style={styles.errorText} />
      </View>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.sourceErrorRetry, pressed && pressedStyle]}
          onPress={onRetry}
        >
          <Text style={styles.sourceErrorRetryText}>{t('common.retry', 'Retry')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
