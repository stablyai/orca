import { CheckCheck } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Every thread is done or snoozed: stands where the open ones would, over those two. */
export function ThreadsCaughtUp() {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.block}>
      <CheckCheck size={30} color={colors.textMuted} strokeWidth={1.6} />
      <Text style={styles.title}>{t('activity.empty.caughtUp', 'You’re all caught up')}</Text>
      <Text style={styles.body}>
        {t('agents.threads.caughtUpBody', 'Snoozed threads come back here by themselves.')}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  block: { alignItems: 'center', paddingTop: 92, paddingBottom: 84, paddingHorizontal: 40 },
  title: { ...type.emptyTitle, color: colors.textPrimary, marginTop: 14 },
  body: {
    ...type.emptyBody,
    color: colors.textMuted,
    marginTop: spacing.xs,
    textAlign: 'center'
  }
}))
