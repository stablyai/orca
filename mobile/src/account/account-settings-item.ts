import { UserRound } from 'lucide-react-native'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileSettingsMenuItem } from '../settings/mobile-settings-menu'
import { accountOn, type PhoneAccountState } from './phone-account'

/** Settings' first row; none while phone sign-in is off or not known yet. */
export function accountSettingsItem(
  state: PhoneAccountState,
  push: (route: '/account' | '/sign-in') => void,
  t: Translate
): MobileSettingsMenuItem | undefined {
  const on = accountOn(state)
  if (!on) {
    return undefined
  }
  return on.account
    ? {
        id: 'account',
        label: t('account.title', 'Account'),
        icon: UserRound,
        value: on.account.email,
        onPress: () => push('/account')
      }
    : {
        id: 'account',
        label: t('account.signIn.title', 'Sign in to Orca'),
        icon: UserRound,
        onPress: () => push('/sign-in')
      }
}
