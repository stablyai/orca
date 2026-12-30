import { useLocalSearchParams } from 'expo-router'
import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn, { UsageProviderSettingsScreen } from '../src/settings/appearance-settings-screen'

export default function AppearanceSettingsRoute() {
  const { section } = useLocalSearchParams<{ section?: string }>()
  if (section === 'usage-providers') {
    return <UsageProviderSettingsScreen />
  }
  return <AppPageRoute pathname="/appearance-settings" builtIn={BuiltIn} />
}
