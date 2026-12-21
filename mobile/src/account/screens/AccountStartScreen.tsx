import { ScanQrCode } from 'lucide-react-native'
import { Text } from 'react-native'
import { OrcaLogo } from '../../components/icons/OrcaLogo'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { AccountButton } from './AccountButton'
import { AccountPageFrame } from './AccountPageFrame'
import { accountTextStylesSheet } from './account-text-styles'

/** Home for a phone with no computer and no account. */
export function AccountStartScreen(props: { onScanCode: () => void; onSignIn: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  return (
    <AccountPageFrame
      centred
      foot={
        <>
          <AccountButton
            tone="primary"
            icon={<ScanQrCode size={18} color={colors.bgBase} strokeWidth={2.2} />}
            label={t('account.start.scan', 'Scan QR code')}
            onPress={props.onScanCode}
          />
          <Text style={styles.or}>{t('account.start.or', 'or')}</Text>
          <AccountButton
            label={t('account.signIn.title', 'Sign in to Orca')}
            onPress={props.onSignIn}
          />
        </>
      }
    >
      <OrcaLogo size={46} />
      <Text style={[text.largeTitle, text.centred, styles.title]} accessibilityRole="header">
        {t('account.start.title', 'Your agents,\non your phone')}
      </Text>
      <Text style={[text.message, text.centred, styles.message]}>
        {t('account.start.message', 'Scan the code in Orca on your computer, or sign in.')}
      </Text>
    </AccountPageFrame>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  title: { marginTop: spacing.xl },
  message: { maxWidth: 260 },
  or: {
    fontSize: 13,
    lineHeight: 18,
    marginVertical: 6,
    color: colors.textMuted,
    textAlign: 'center'
  }
}))
