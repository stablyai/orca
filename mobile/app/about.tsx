import { Linking } from 'react-native'
import { useRouter } from 'expo-router'
import { installedAppVersion, installedAppBuildVersion } from '../src/native-app-version'
import AboutScreen from '../src/settings/about-screen'
import { SettingsAppUpdateSection } from '../src/settings/settings-app-update-section'

function getVersionLabel(): string {
  const version = installedAppVersion ?? '?.?.?'
  const build = installedAppBuildVersion
  return build ? `v${version} (${build})` : `v${version}`
}

export default function NativeAboutRoute() {
  const router = useRouter()
  return (
    <AboutScreen
      onBack={() => router.back()}
      openExternal={(url) => Linking.openURL(url)}
      versionLabel={getVersionLabel()}
    >
      <SettingsAppUpdateSection />
    </AboutScreen>
  )
}
