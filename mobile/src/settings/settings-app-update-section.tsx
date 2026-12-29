import { useEffect, useState } from 'react'
import { Alert } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { checkForAppUpdate, openKnownAppUpdate, useAppUpdateFacts } from './app-update-facts'
import { AppUpdateSettingsRows, type AppUpdateCheckRowStatus } from './app-update-settings-rows'

const CHECK_RESULT_VISIBLE_MS = 3000
const RELATIVE_TIME_TICK_MS = 60_000

export function SettingsAppUpdateSection() {
  const t = useMobileTranslation()
  const state = useAppUpdateFacts()
  const [result, setResult] = useState<'up-to-date' | 'failed' | null>(null)
  // Tick only when the relative label can age past just now.
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), RELATIVE_TIME_TICK_MS)
    return () => clearInterval(tick)
  }, [])

  useEffect(() => {
    if (result === null) {
      return
    }
    const hide = setTimeout(() => setResult(null), CHECK_RESULT_VISIBLE_MS)
    return () => clearTimeout(hide)
  }, [result])

  const runCheck = () => {
    setResult(null)
    void checkForAppUpdate().then((outcome) => {
      setResult(outcome === 'available' ? null : outcome)
    })
  }

  const handleUpdate = () => {
    void openKnownAppUpdate().then((opened) => {
      if (!opened) {
        Alert.alert(t('settings.aboutScreen.openLinkFailed', 'Could not open the link. Try again.'))
      }
    })
  }

  const checkStatus: AppUpdateCheckRowStatus = state.checking ? 'checking' : (result ?? 'idle')
  return (
    <AppUpdateSettingsRows
      available={state.available}
      lastCheckedAt={state.lastCheckedAt}
      now={now}
      checkStatus={checkStatus}
      onUpdate={handleUpdate}
      onCheck={state.canCheck ? runCheck : undefined}
    />
  )
}
