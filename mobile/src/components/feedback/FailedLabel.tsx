import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** Paper's Badge status label in its danger tone: 20 pt tall, radius 6, 12/16 medium. */
export function FailedLabel() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.label}>
      <Text style={styles.text} numberOfLines={1}>
        {t('agents.sections.failed', 'Failed')}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  label: {
    flexShrink: 0,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: 6,
    justifyContent: 'center',
    backgroundColor: colors.failedLabelFill
  },
  text: { fontSize: 12, lineHeight: 16, fontWeight: '500', color: colors.failedLabelText }
}))
