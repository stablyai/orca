import { useState } from 'react'
import { Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { TextField } from '../../components/composer-input/TextField'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { phoneAccount } from '../phone-account'
import { AccountError } from './AccountError'
import { AccountPageFrame } from './AccountPageFrame'
import { AccountSignedIn } from './AccountSignedIn'
import { accountTextStylesSheet } from './account-text-styles'
import { signInProblem } from './sign-in-problem'
import { useSignInScreen } from './use-leave-for-home'

export function AccountWorkEmailScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const text = useThemedStyles(accountTextStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const on = useSignInScreen()
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<{ email: string; message: string | null } | null>(null)
  if (!on) {
    return null
  }
  if (on.account) {
    return <AccountSignedIn />
  }

  const workEmail = email.trim()
  // Only for the email it was about: it can be edited meanwhile.
  const error = failed?.email === workEmail ? failed.message : null
  const ready = /^\S+@\S+$/.test(workEmail)
  const submit = async () => {
    if (!ready || pending) {
      return
    }
    setPending(true)
    setFailed(null)
    const result = await phoneAccount
      .signIn({ method: 'company', workEmail })
      .catch(() => 'failed' as const)
    setPending(false)
    setFailed({ email: workEmail, message: signInProblem(result, t) })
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
        {error ? <AccountError message={error} /> : null}
      </View>
    </AccountPageFrame>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  form: { paddingTop: 72, paddingBottom: spacing.xl },
  title: { marginBottom: spacing.xxl }
}))
