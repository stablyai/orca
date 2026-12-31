import { Laptop, ScanQrCode } from 'lucide-react-native'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { GetOrcaLine } from '../../home/GetOrcaLine'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { AccountButton } from './AccountButton'
import { accountTextStylesSheet } from './account-text-styles'

// Stands in for the email so it can be bold inside the sentence.
const EMAIL_SLOT = '\uFFFC'

/** Feed for a signed-in phone with no computer yet. */
export function AccountNoComputer(props: {
  email: string
  unreachable: boolean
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
        {/* A code also works with an older Orca and with a server, which never show up here. */}
        <Text style={[text.message, styles.message]}>
          {t(
            'account.noComputer.useCode',
            'Not showing up? Scan the code in Settings\u00a0→\u00a0Mobile there.'
          )}
        </Text>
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
        <AccountButton
          tone="primary"
          icon={<ScanQrCode size={18} color={colors.onAccent} strokeWidth={2.2} />}
          label={t('account.start.scan', 'Scan QR code')}
          onPress={props.onScanCode}
        />
        <GetOrcaLine />
      </View>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { paddingHorizontal: spacing.lg, paddingTop: 72, paddingBottom: spacing.lg },
  title: { marginTop: spacing.xl },
  message: { maxWidth: 310 },
  email: { fontWeight: '600', color: colors.textPrimary },
  waiting: { alignSelf: 'flex-start', marginTop: spacing.xxl },
  foot: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }
}))
