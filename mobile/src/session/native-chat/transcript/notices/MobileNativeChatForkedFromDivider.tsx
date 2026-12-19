import { MobileNativeChatForkedFromContext } from './mobile-native-chat-notice-context'
import { useContext } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { mobileNativeChatDividerStylesSheet } from '../MobileNativeChatDivider'

export function MobileNativeChatForkedFromDivider({
  sourceName,
  sourceSessionId
}: {
  sourceName: string
  sourceSessionId: string
}): React.JSX.Element {
  const t = useMobileTranslation()
  const openForkSource = useContext(MobileNativeChatForkedFromContext)
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  return (
    // No label on the row: it would replace the text and hide the source link from screen readers.
    <View style={styles.divider}>
      <View style={styles.rule} />
      <Text style={styles.dividerLabel}>
        {t('chat.notice.forkedFrom', 'Forked from')}{' '}
        {openForkSource ? (
          <Text
            accessibilityRole="link"
            style={styles.dividerLink}
            onPress={() => openForkSource(sourceSessionId)}
          >
            {sourceName}
          </Text>
        ) : (
          sourceName
        )}
      </Text>
      <View style={styles.rule} />
    </View>
  )
}
