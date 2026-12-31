import { Mail } from 'lucide-react-native'
import { useState, type ReactNode } from 'react'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { MobileConnectorLogo } from '../../bots/connectors/MobileConnectorSourceIcon'
import { OrcaLogo } from '../../components/icons/OrcaLogo'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { phoneAccount, type SignInMethod, type SignInResult } from '../phone-account'
import { AccountButton, appleInk } from './AccountButton'
import { AccountError } from './AccountError'
import { AccountPageFrame } from './AccountPageFrame'
import { AccountSignedIn } from './AccountSignedIn'
import { accountTextStylesSheet } from './account-text-styles'
import { signInProblem } from './sign-in-problem'
import { useSignInScreen } from './use-leave-for-home'

const ICON_SIZE = 18
/** Three lines, with their gap above. */
const PROBLEM_HEIGHT = 62

export function AccountSignInScreen() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const colors = useMobileColors()
  const scheme = useMobileColorScheme()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const on = useSignInScreen()
  const { fontScale } = useWindowDimensions()
  const [pending, setPending] = useState<SignInMethod | null>(null)
  // Undefined until something is tapped here, so a problem from before the app closed shows first.
  const [ended, setEnded] = useState<SignInResult | null>()
  if (!on) {
    return null
  }
  if (on.account) {
    return <AccountSignedIn />
  }

  const signIn = async (method: Exclude<SignInMethod, 'company'>) => {
    setPending(method)
    setEnded(null)
    const result = await phoneAccount.signIn({ method }).catch(() => 'failed' as const)
    setPending(null)
    setEnded(result)
  }
  const last = ended === undefined ? on.lastProblem : ended
  const problem = last && signInProblem(last, t)
  const buttons: Record<
    Exclude<SignInMethod, 'company'>,
    { label: string; icon: ReactNode; tone?: 'apple' }
  > = {
    apple: {
      label: t('account.signIn.apple', 'Continue with Apple'),
      icon: <AppleLogo color={appleInk(scheme)} />,
      tone: 'apple'
    },
    google: {
      label: t('account.signIn.google', 'Continue with Google'),
      icon: <MobileConnectorLogo source="google" size={ICON_SIZE} />
    },
    github: {
      label: t('account.signIn.github', 'Continue with GitHub'),
      icon: <MobileConnectorLogo source="github" size={ICON_SIZE} />
    },
    email: {
      label: t('account.signIn.email', 'Continue with email'),
      icon: <Mail size={ICON_SIZE} color={colors.textPrimary} />
    }
  }

  return (
    <AccountPageFrame
      centred
      onBack={() => router.back()}
      onTouchStart={() => setEnded(null)}
      foot={
        <View style={styles.methods}>
          {on.methods.map((method) =>
            method === 'company' ? (
              <Pressable
                key={method}
                accessibilityRole="button"
                accessibilityState={{ disabled: pending !== null }}
                disabled={pending !== null}
                onPress={() => router.push('/sign-in-company')}
                style={({ pressed }) => [styles.company, pressed && pressedStyle]}
              >
                <Text style={styles.companyLabel}>
                  {t('account.signIn.company', 'Sign in with company SSO')}
                </Text>
              </Pressable>
            ) : (
              <AccountButton
                key={method}
                {...buttons[method]}
                pending={pending === method}
                disabled={pending !== null && pending !== method}
                onPress={() => void signIn(method)}
              />
            )
          )}
        </View>
      }
    >
      <View style={styles.space} />
      <OrcaLogo size={38} />
      <Text style={[text.title, text.centred, styles.title]} accessibilityRole="header">
        {t('account.signIn.title', 'Sign in to Orca')}
      </Text>
      {/* Room for the message is always there, so nothing moves when it appears. */}
      <View style={[styles.space, { minHeight: PROBLEM_HEIGHT * fontScale }]}>
        {problem ? <AccountError centred message={problem} /> : null}
      </View>
    </AccountPageFrame>
  )
}

function AppleLogo({ color }: { color: string }) {
  return (
    <Svg width={ICON_SIZE} height={ICON_SIZE} viewBox="0 0 24 24" fill={color}>
      <Path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </Svg>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  title: { marginTop: spacing.lg },
  space: { flexGrow: 1, flexBasis: 0, alignSelf: 'stretch' },
  methods: { gap: 10 },
  company: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  companyLabel: { ...type.buttonCompact, color: colors.textMuted, textAlign: 'center' }
}))
