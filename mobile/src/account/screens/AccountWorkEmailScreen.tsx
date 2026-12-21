import { useState } from 'react'
import { Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { TextField } from '../../components/composer-input/TextField'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { phoneAccount, usePhoneAccountState } from '../phone-account'
import { AccountPageFrame } from './AccountPageFrame'
import { accountTextStylesSheet } from './account-text-styles'
import { signInProblem } from './sign-in-problem'
import { useLeaveForHome } from './use-leave-for-home'

export function AccountWorkEmailScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const state = usePhoneAccountState()
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useLeaveForHome(!state || state.account !== null)
  if (!state) {
    return null
  }

  const workEmail = email.trim()
  const ready = /^\S+@\S+$/.test(workEmail)
  const submit = async () => {
    if (!ready || pending) {
      return
    }
    setPending(true)
    setError(null)
    const problem = signInProblem(await phoneAccount.signIn({ method: 'company', workEmail }), t)
    setPending(false)
    setError(problem?.message ?? null)
  }
  const label = t('account.workEmail.placeholder', 'Email')

  return (
    <AccountPageFrame
      onBack={() => router.back()}
      foot={
        <SheetPrimaryButton
          label={t('common.continue', 'Continue')}
          disabled={!ready}
          busy={pending}
          onPress={() => void submit()}
        />
      }
    >
      <View style={styles.form}>
        <Text style={[text.title, text.centred, styles.title]} accessibilityRole="header">
          {t('account.workEmail.title', 'Enter your work email')}
        </Text>
        <TextField
          value={email}
          onChangeText={setEmail}
          placeholder={label}
          accessibilityLabel={label}
          autoFocus
          inputMode="email"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
        {error ? <SettingsNote error>{error}</SettingsNote> : null}
      </View>
    </AccountPageFrame>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  form: { paddingTop: 72, paddingBottom: spacing.xl },
  title: { marginBottom: spacing.xxl }
}))
