import { ScanQrCode, Settings } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Text, useWindowDimensions, View, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { MotionView } from '../../components/motion/css-transition'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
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
import { LogoLines } from './logo-lines/LogoLines'
import { placeLogoLines } from './logo-lines/place-logo-lines'

const SIGN_IN_FADE = { duration: MOTION_ROLES.contentSwap.crossfadeMs, curve: EASE_OUT }

/** Home for a phone with no computer and no account. */
export function AccountStartScreen() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const colors = useMobileColors()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const tabTitle = useMobileHomeTabTitle()
  const { width } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const words = useRef<HostInstance>(null)
  const [wordsTop, setWordsTop] = useState<number | null>(null)
  const [touches, setTouches] = useState(0)
  const state = usePhoneAccountState()
  // Scanning works before the service has said whether this phone can sign in.
  const known = state !== 'unknown'
  const signIn = useMotionState({ opacity: known ? 1 : 0 }, SIGN_IN_FADE)
  const signedOut = accountOn(state)?.signedOutByService
  const place = wordsTop === null ? null : placeLogoLines(wordsTop, width, insets.top)
  return (
    <AccountPageFrame
      onTouchStart={() => setTouches((count) => count + 1)}
      backdrop={
        place === null ? null : (
          <View style={[styles.art, { top: place.top }]}>
            <LogoLines width={width} height={place.height} scale={place.scale} touches={touches} />
          </View>
        )
      }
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
          <View style={styles.start}>
            <MotionView
              ref={signIn.ref}
              style={signIn.style}
              pointerEvents={known ? 'auto' : 'none'}
              accessibilityElementsHidden={!known}
              importantForAccessibility={known ? 'auto' : 'no-hide-descendants'}
            >
              <AccountButton
                tone="primary"
                label={t('account.signIn.title', 'Sign in to Orca')}
                onPress={() => router.push('/sign-in')}
              />
            </MotionView>
            <AccountButton
              icon={<ScanQrCode size={18} color={colors.textPrimary} strokeWidth={2.2} />}
              label={t('account.start.scan', 'Scan QR code')}
              onPress={() => router.push('/pair-scan')}
            />
            <GetOrcaLine />
          </View>
        )
      }
    >
      <View
        ref={words}
        style={styles.words}
        onLayout={() => words.current?.measureInWindow((_x, y) => setWordsTop(y))}
      >
        <Text
          style={[text.largeTitle, text.centred]}
          textBreakStrategy="balanced"
          accessibilityRole="header"
        >
          {signedOut
            ? t('account.signedOut.title', 'You are signed out')
            : t('account.start.moving', 'Keep your agents moving from\u00a0anywhere')}
        </Text>
        <Text style={[text.message, text.centred, styles.message]} textBreakStrategy="balanced">
          {signedOut
            ? t('account.signedOut.message', 'Sign in again to see your computers.')
            : t(
                'account.start.connect',
                'Sign in to connect all your computers, or scan a QR code.'
              )}
        </Text>
      </View>
    </AccountPageFrame>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  art: { position: 'absolute', left: 0 },
  words: { marginTop: 'auto', paddingBottom: 28, alignItems: 'center' },
  message: { maxWidth: 320 },
  foot: { gap: spacing.sm },
  start: { gap: spacing.md }
}))
