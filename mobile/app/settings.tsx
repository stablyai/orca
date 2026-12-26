import { Linking } from 'react-native'
import { useRouter } from 'expo-router'
import { accountSettingsItem } from '../src/account/account-settings-item'
import { usePhoneAccountState } from '../src/account/phone-account'
import SettingsMenuScreen from '../src/settings/settings-menu-screen'
import { PendingCredentialCleanupCard } from '../src/settings/pending-credential-cleanup-card'
import { useAppUpdateState } from '../src/app-update/app-update-runtime'
import { installedAppVersion } from '../src/native-app-version'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'

export default function NativeSettingsRoute() {
  const router = useRouter()
  const t = useMobileTranslation()
  const update = useAppUpdateState()
  const account = usePhoneAccountState()
  return (
    <SettingsMenuScreen
      push={(route) => router.push(route)}
      accountItem={accountSettingsItem(account, (route) => router.push(route), t)}
      openExternal={(url) => Linking.openURL(url)}
      aboutValue={
        update.available
          ? t('settings.menuItems.updateAvailable', 'Update available')
          : (installedAppVersion ?? undefined)
      }
    >
      <PendingCredentialCleanupCard />
    </SettingsMenuScreen>
  )
}
