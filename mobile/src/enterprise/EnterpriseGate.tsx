import * as SplashScreen from 'expo-splash-screen'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Alert, ScrollView, Text } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobilePendingButton } from '../components/controls/MobilePendingButton'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import { radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { onEnterpriseSignInRequest, unavailablePolicy, updateMobilePolicy } from './access-events'
import { signInEnterprise, signOutEnterprise } from './identity'
import { useMobileAccess } from './use-mobile-access'

updateMobilePolicy(unavailablePolicy)

type Access = ReturnType<typeof useMobileAccess>
const Account = createContext<{ email?: string; open: () => void } | null>(null)

export function EnterpriseGate({ children }: { children: ReactNode }) {
  const access = useMobileAccess()
  const [requested, setRequested] = useState(false)
  const dismissed = useRef(false)
  const identity = access.state?.identity
  const account = useMemo(
    () => ({ email: identity?.email, open: () => setRequested(true) }),
    [identity?.email]
  )
  useEffect(
    () =>
      onEnterpriseSignInRequest(() => {
        if (!dismissed.current) {
          setRequested(true)
        }
      }),
    []
  )

  if (access.block === 'pending') {
    return null
  }
  if (access.block || requested) {
    return (
      <EnterpriseSignIn
        access={access}
        onSuccess={() => {
          dismissed.current = false
          setRequested(false)
        }}
        onDismiss={
          access.block
            ? undefined
            : () => {
                // Avoid a failed host's background reconnect repeatedly interrupting other hosts.
                dismissed.current = true
                setRequested(false)
              }
        }
      />
    )
  }
  return (
    <Account.Provider
      key={identity && JSON.stringify([identity.userId, identity.orgIds])}
      value={account}
    >
      {children}
    </Account.Provider>
  )
}

export function EnterpriseSettings() {
  const t = useMobileTranslation()
  const account = useContext(Account)
  if (!account) {
    return null
  }
  const signOut = async () => {
    try {
      await signOutEnterprise()
    } catch {
      Alert.alert(
        t('enterprise.signOutFailed', 'Could not clear your saved sign-in. Please try again.')
      )
    }
  }
  return (
    <SettingsSection title={t('enterprise.account', 'Enterprise account')}>
      <ListRow
        title={
          account.email
            ? t('enterprise.signOut', 'Sign out of Orca')
            : t('enterprise.signIn', 'Sign in with your organization')
        }
        subtitle={account.email}
        onPress={account.email ? signOut : account.open}
        accent
      />
    </SettingsSection>
  )
}

type OrgChoice = { organizations: { orgId: string; name: string }[]; select: (id: string) => void }

function EnterpriseSignIn({
  access,
  onSuccess,
  onDismiss
}: {
  access: Access
  onSuccess: () => void
  onDismiss?: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [choice, setChoice] = useState<OrgChoice | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const attempt = useRef<AbortController | null>(null)
  const policy = access.state?.policy
  useEffect(() => () => attempt.current?.abort(), [])
  const signIn = async () => {
    if (attempt.current) {
      return
    }
    const controller = new AbortController()
    attempt.current = controller
    setBusy(true)
    setFailure('')
    const config = policy?.status === 'active' ? policy.policy : undefined
    try {
      await signInEnterprise({
        allowedOrgIds: config?.allowedOrgIds,
        ssoDomainHint: config?.ssoDomainHint,
        signal: controller.signal,
        chooseOrg: (organizations) =>
          new Promise<string>((resolve, reject) => {
            const cancel = () => reject(new Error('enterprise_sign_in_cancelled'))
            if (controller.signal.aborted) {
              return cancel()
            }
            controller.signal.addEventListener('abort', cancel, { once: true })
            setChoice({
              organizations,
              select(id) {
                controller.signal.removeEventListener('abort', cancel)
                setChoice(null)
                resolve(id)
              }
            })
          })
      })
      if (!controller.signal.aborted) {
        onSuccess()
      }
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (!controller.signal.aborted && code !== 'enterprise_sign_in_cancelled') {
        setFailure(code || 'failed')
      }
    } finally {
      if (attempt.current === controller) {
        attempt.current = null
        setBusy(false)
        setChoice(null)
      }
    }
  }
  const invalid = access.block === 'policy'
  const explanation = invalid
    ? t(
        'enterprise.invalid',
        'Orca couldn’t read the managed settings on this device. Retry or contact your administrator.'
      )
    : access.block === 'expired'
      ? t(
          'enterprise.expired',
          'The offline sign-in period has ended. Connect to the internet to verify your organization.'
        )
      : access.block === 'organization'
        ? t('enterprise.wrongOrg', 'Please sign in with an account from an approved organization.')
        : t(
            'enterprise.instructions',
            'Use your work account to connect to your organization’s computers.'
          )
  const errorMessage =
    failure === 'enterprise_org_required'
      ? t('enterprise.denied', 'This account doesn’t belong to an approved organization.')
      : failure === 'enterprise_mobile_disabled'
        ? t('enterprise.disabled', 'Your organization has disabled mobile access.')
        : failure === 'enterprise_mfa_required'
          ? t(
              'enterprise.mfa',
              'Complete your organization’s multi-factor authentication and try again.'
            )
          : t('enterprise.failed', 'Sign-in didn’t finish. Check your connection and try again.')
  return (
    <SafeAreaView
      style={styles.page}
      onLayout={() => void SplashScreen.hideAsync().catch(() => {})}
    >
      <ScrollView contentContainerStyle={styles.content}>
        <OrcaLogo size={30} />
        <Text accessibilityRole="header" style={styles.title}>
          {choice
            ? t('enterprise.choose', 'Choose an organization')
            : invalid
              ? t('enterprise.check', 'Check managed settings')
              : t('enterprise.signIn', 'Sign in with your organization')}
        </Text>
        {choice ? (
          <ListGroup>
            {choice.organizations.map((org) => (
              <ListRow key={org.orgId} title={org.name} onPress={() => choice.select(org.orgId)} />
            ))}
          </ListGroup>
        ) : (
          <>
            <Text style={styles.note}>{explanation}</Text>
            {failure ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {errorMessage}
              </Text>
            ) : null}
            <MobilePendingButton
              style={styles.primary}
              labelStyle={styles.primaryLabel}
              label={
                invalid
                  ? t('common.retry', 'Retry')
                  : t('enterprise.continue', 'Continue to sign in')
              }
              pending={busy}
              spinnerColor={colors.bgBase}
              onPress={invalid ? access.retry : signIn}
            />
          </>
        )}
        {busy || onDismiss ? (
          <MobilePendingButton
            style={styles.secondary}
            labelStyle={styles.secondaryLabel}
            label={t('common.cancel', 'Cancel')}
            spinnerColor={colors.textPrimary}
            onPress={busy ? () => attempt.current?.abort() : () => onDismiss?.()}
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.bgBase },
  content: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    padding: spacing.xl
  },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  note: { color: colors.textSecondary, fontSize: typography.bodySize },
  error: { color: colors.statusRed, fontSize: typography.bodySize },
  primary: {
    backgroundColor: colors.surfaceBright,
    minHeight: 48,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  primaryLabel: { color: colors.bgBase, fontSize: typography.bodySize, fontWeight: '600' },
  secondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  secondaryLabel: { color: colors.textPrimary, fontSize: typography.bodySize }
}))
