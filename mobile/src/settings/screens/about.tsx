import { useRef, useState } from 'react'
import { CRASH_TEST_TAPS, MobileCrashTestSheet } from '../../diagnostics/crash/MobileCrashTestSheet'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { openExternalLink } from '../../platform/external-links/external-link'
import AboutScreen from '../about-screen'
import { useSettingsAppFacts } from '../settings-app-facts'
import { SettingsAppUpdateSection } from '../settings-app-update-section'

export default function AboutPage() {
  const router = useRouteHandoff()
  const { versionLabel } = useSettingsAppFacts()
  const versionTaps = useRef(0)
  const [crashTest, setCrashTest] = useState(false)
  return (
    <AboutScreen
      onBack={() => router.back()}
      openExternal={async (url) => {
        if (!(await openExternalLink(url))) {
          throw new Error('nothing opened the link')
        }
      }}
      versionLabel={versionLabel}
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
