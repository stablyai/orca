import { useRouter } from 'expo-router'
import { Pressable, Text } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { layout, pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { usePhoneAccountOn } from '../phone-account'

/** Under the computers that are left: why the account's are gone. */
export function SignedOutLine() {
  const t = useMobileTranslation()
  const router = useRouter()
  const styles = useThemedStyles(stylesSheet)
  if (!usePhoneAccountOn()?.signedOutByService) {
    return null
  }
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.push('/sign-in')}
      style={({ pressed }) => [styles.line, pressed && pressedStyle]}
    >
      <Text style={styles.text}>
        {t('account.signedOut.line', 'You were signed out of Orca.')}{' '}
        <Text style={styles.link}>{t('account.signedOut.signIn', 'Sign in')}</Text>
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: layout.screenInset,
    paddingVertical: spacing.sm
  },
  text: { ...type.rowSubtitle, color: colors.textMuted },
  link: { color: colors.accentBlue }
}))
