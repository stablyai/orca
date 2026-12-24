import { useRef, useState } from 'react'
import { Linking, Platform } from 'react-native'
import { useRouter } from 'expo-router'
import { installedAppVersion, installedAppBuildVersion } from '../src/native-app-version'
import AboutScreen from '../src/settings/about-screen'
import { SettingsAppUpdateSection } from '../src/settings/settings-app-update-section'
import {
  CRASH_TEST_TAPS,
  MobileCrashTestSheet
} from '../src/diagnostics/crash/MobileCrashTestSheet'

function getVersionLabel(): string {
  const version = installedAppVersion ?? '?.?.?'
  const build = installedAppBuildVersion
  return build ? `v${version} (${build})` : `v${version}`
}

export default function NativeAboutRoute() {
  const router = useRouter()
  const versionTaps = useRef(0)
  const [crashTest, setCrashTest] = useState(false)
  return (
    <AboutScreen
      onBack={() => router.back()}
      openExternal={(url) => Linking.openURL(url)}
      versionLabel={getVersionLabel()}
      onVersionPress={() => {
        versionTaps.current += 1
        if (versionTaps.current >= CRASH_TEST_TAPS) {
          versionTaps.current = 0
          setCrashTest(true)
        }
      }}
    >
      <SettingsAppUpdateSection />
      <MobileCrashTestSheet visible={crashTest} onClose={() => setCrashTest(false)} />
    </AboutScreen>
  )
}
