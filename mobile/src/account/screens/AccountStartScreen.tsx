import { ScanQrCode, Settings, UserRound } from 'lucide-react-native'
import { Text, useWindowDimensions, View } from 'react-native'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { OrcaLogo } from '../../components/icons/OrcaLogo'
import { MotionView } from '../../components/motion/css-transition'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { NAV_BAR_HEIGHT } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { GetOrcaLine } from '../../home/GetOrcaLine'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from '../../home/tabs/MobileHomeTabHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { accountOn, usePhoneAccountState } from '../phone-account'
import { AccountButton } from './AccountButton'
import { AccountPageFrame } from './AccountPageFrame'
import { accountTextStylesSheet } from './account-text-styles'

const SIGN_IN_FADE = { duration: MOTION_ROLES.contentSwap.crossfadeMs, curve: EASE_OUT }

/** Home for a phone with no computer and no account. */
export function AccountStartScreen() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const colors = useMobileColors()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const tabTitle = useMobileHomeTabTitle()
  const largeText = useWindowDimensions().fontScale > 1.3
  const state = usePhoneAccountState()
  // Scanning works before the service has said whether this phone can sign in.
  const known = state !== 'unknown'
  const signIn = useMotionState({ opacity: known ? 1 : 0 }, SIGN_IN_FADE)
  const signedOut = accountOn(state)?.signedOutByService
  return (
    <AccountPageFrame
      centred
      header={
        <MobileHomeTabHeader
          tabTitle={tabTitle}
          trailing={
            <NavBarButton
              icon={Settings}
              accessibilityLabel={t('common.settings', 'Settings')}
              onPress={() => router.push('/settings')}
            />
          }
        />
      }
      foot={
        signedOut ? (
          <View style={styles.foot}>
            <AccountButton
              tone="primary"
              label={t('account.signIn.title', 'Sign in to Orca')}
              onPress={() => router.push('/sign-in')}
            />
            <SheetSecondaryButton
              icon={ScanQrCode}
              label={t('account.noComputer.scan', 'Scan QR code instead')}
              onPress={() => router.push('/pair-scan')}
            />
          </View>
        ) : (
          <>
            <AccountButton
              tone="primary"
              icon={<ScanQrCode size={18} color={colors.onAccent} strokeWidth={2.2} />}
              label={t('account.start.scan', 'Scan QR code')}
              onPress={() => router.push('/pair-scan')}
            />
            <MotionView
              ref={signIn.ref}
              style={signIn.style}
              pointerEvents={known ? 'auto' : 'none'}
              accessibilityElementsHidden={!known}
              importantForAccessibility={known ? 'auto' : 'no-hide-descendants'}
            >
              <Text style={styles.or}>{t('account.start.or', 'or')}</Text>
              <AccountButton
                label={t('account.signIn.title', 'Sign in to Orca')}
                onPress={() => router.push('/sign-in')}
              />
              <GetOrcaLine />
            </MotionView>
          </>
        )
      }
    >
      {signedOut ? (
        <UserRound size={40} color={colors.textPrimary} strokeWidth={1.75} />
      ) : (
        <OrcaLogo size={46} />
      )}
      <Text style={[text.largeTitle, text.centred, styles.title]} accessibilityRole="header">
        {signedOut
          ? t('account.signedOut.title', 'You are signed out')
          : t('account.start.title', 'Your agents,\non your phone')}
      </Text>
      <Text style={[text.message, text.centred, styles.message]}>
        {signedOut
          ? t('account.signedOut.message', 'Sign in again to see your computers.')
          : t('account.start.message', 'Scan the code in Orca on your computer, or sign in.')}
      </Text>
      {/* Large text needs the room more than a centred logo. */}
      {largeText ? null : <View style={styles.headerBalance} />}
    </AccountPageFrame>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  title: { marginTop: spacing.xl },
  // As tall as the header, so the logo sits in the middle of the screen.
  headerBalance: { height: NAV_BAR_HEIGHT + spacing.xs + spacing.xsm },
  message: { maxWidth: 260 },
  foot: { gap: spacing.sm },
  or: {
    fontSize: 13,
    lineHeight: 18,
    marginVertical: 6,
    color: colors.textMuted,
    textAlign: 'center'
  }
}))
