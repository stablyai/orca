import { Laptop, ScanQrCode } from 'lucide-react-native'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { accountTextStylesSheet } from './account-text-styles'
import { UpdateNeededText } from './UpdateNeededText'

// Stands in for the email so it can be bold inside the sentence.
const EMAIL_SLOT = '\uFFFC'

/** Feed for a signed-in phone with no computer yet. */
export function AccountNoComputer(props: {
  email: string
  unreachable: boolean
  updateNeeded: boolean
  onScanCode: () => void
  /** What floats over the screen's foot, e.g. Home's tab bar. */
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const [before, after] = t(
    'account.noComputer.message',
    'Sign in there as {{email}} and it shows up here.',
    { email: EMAIL_SLOT }
  ).split(EMAIL_SLOT)
  return (
    <>
      <ScrollView contentContainerStyle={styles.content}>
        <Laptop size={26} color={colors.textSecondary} strokeWidth={1.75} />
        <Text style={[text.largeTitle, styles.title]} accessibilityRole="header">
          {t('account.noComputer.title', 'Open Orca on\nyour computer')}
        </Text>
        <Text style={[text.message, styles.message]}>
          {before}
          <Text style={styles.email}>{props.email}</Text>
          {after}
        </Text>
        {props.updateNeeded ? (
          <View style={styles.update}>
            <UpdateNeededText style={[text.message, styles.updateText]} />
          </View>
        ) : null}
        <ActivityIndicator
          accessibilityLabel={t('account.noComputer.waiting', 'Waiting for your computer')}
          size="small"
          color={colors.textSecondary}
          style={styles.waiting}
        />
        {props.unreachable ? (
          <Text style={[text.message, styles.message]} accessibilityLiveRegion="polite">
            {t('account.signIn.unreachable', 'Can’t reach Orca. Check your internet connection.')}
          </Text>
        ) : null}
      </ScrollView>
      <View style={[styles.foot, { marginBottom: props.bottomInset ?? 0 }]}>
        <SheetSecondaryButton
          icon={ScanQrCode}
          label={t('account.noComputer.scan', 'Scan QR code instead')}
          onPress={props.onScanCode}
        />
      </View>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { paddingHorizontal: spacing.lg, paddingTop: 72, paddingBottom: spacing.lg },
  title: { marginTop: spacing.xl },
  message: { maxWidth: 310 },
  update: { marginTop: spacing.md },
  updateText: { marginTop: 0 },
  email: { fontWeight: '600', color: colors.textPrimary },
  waiting: { alignSelf: 'flex-start', marginTop: spacing.xxl },
  foot: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }
}))
