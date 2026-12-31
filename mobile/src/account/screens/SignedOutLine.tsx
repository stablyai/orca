import { useRouteHandoff } from '../../navigation/route-handoff'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { layout, pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { usePhoneAccountOn } from '../phone-account'
import { UpdateNeededText } from './UpdateNeededText'

/** Under the computers that are left: why the account's are gone. */
export function SignedOutLine() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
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

/** Under the computers: why one that came with the sign-in can't be let in just now. */
export function OrcaUnreachableLine() {
  const t = useMobileTranslation()
  return (
    <QuietLine
      text={t('account.signIn.unreachable', 'Can’t reach Orca. Check your internet connection.')}
    />
  )
}

/** Under the computers: why one of the account is not among them. */
export function UpdateNeededLine() {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.line}>
      <UpdateNeededText style={styles.text} />
    </View>
  )
}

function QuietLine({ text }: { text: string }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.line}>
      <Text style={styles.text} accessibilityLiveRegion="polite">
        {text}
      </Text>
    </View>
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
