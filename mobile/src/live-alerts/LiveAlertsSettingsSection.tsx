import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import type { LiveAlertsCapabilities, LiveAlertsNativeAdapter } from './live-alert-types'
import { liveAlertsNative } from './live-alerts-native'
import {
  DEFAULT_LIVE_ALERTS_PREFERENCES,
  loadLiveAlertsPreferences,
  saveLiveAlertsPreferences,
  type LiveAlertsPreferences
} from './live-alerts-preferences'

/** Android 16+ only: the user turned Orca's Live Updates off in system settings. */
function promotionBlocked(capabilities: LiveAlertsCapabilities | null): boolean {
  if (!capabilities?.notificationsEnabled || !capabilities.promotionApi) {
    return false
  }
  return !capabilities.canPostPromoted
}

function LiveAlertsSettingsPanel({ native }: { native: LiveAlertsNativeAdapter }) {
  const t = useMobileTranslation()
  const [preferences, setPreferences] = useState(DEFAULT_LIVE_ALERTS_PREFERENCES)
  const [loaded, setLoaded] = useState(false)
  const [capabilities, setCapabilities] = useState(() => native.capabilities())
  const [saveFailed, setSaveFailed] = useState(false)
  const applied = useRef(DEFAULT_LIVE_ALERTS_PREFERENCES)
  const saving = useRef(false)
  const wanted = useRef<LiveAlertsPreferences | null>(null)

  const refresh = useCallback(() => {
    setCapabilities(native.capabilities())
    void loadLiveAlertsPreferences().then((value) => {
      if (!saving.current) {
        applied.current = value
        setPreferences(value)
        setSaveFailed(false)
      }
      setLoaded(true)
    })
  }, [native])

  // Permissions and Live Update access change in system settings; re-read on return.
  useEffect(() => {
    refresh()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh()
      }
    })
    return () => subscription.remove()
  }, [refresh])

  const change = async (next: LiveAlertsPreferences) => {
    wanted.current = next
    setPreferences(next)
    setSaveFailed(false)
    if (saving.current) {
      return
    }
    saving.current = true
    try {
      while (wanted.current) {
        const target = wanted.current
        wanted.current = null
        try {
          await saveLiveAlertsPreferences(target)
          applied.current = target
        } catch {
          wanted.current = null
          setPreferences(applied.current)
          setSaveFailed(true)
          return
        }
      }
    } finally {
      saving.current = false
    }
  }

  const title = t('liveAlerts.settings.title', 'Live agent status')
  const notificationsOff = capabilities?.notificationsEnabled === false
  const batteryHint = t(
    'liveAlerts.settings.batteryHint',
    'Some phones pause apps in the background. Set Orca’s battery usage to Unrestricted so the status keeps updating.'
  )
  return (
    <SettingsSection
      title={title}
      footer={
        notificationsOff || saveFailed ? (
          <>
            {notificationsOff ? (
              <SettingsNote>
                {t('liveAlerts.settings.notificationsOff', 'Notifications are off for Orca')}
              </SettingsNote>
            ) : null}
            {saveFailed ? (
              <SettingsNote error>
                {t('liveAlerts.settings.saveFailed', 'Couldn’t save the setting. Try again.')}
              </SettingsNote>
            ) : null}
          </>
        ) : undefined
      }
    >
      <ListRow
        key="enabled"
        title={title}
        subtitle={t(
          'liveAlerts.settings.hint',
          'Show an ongoing notification and status-bar chip while agents run.'
        )}
        accessory={
          <MobileSwitch
            accessibilityLabel={title}
            testID="live-alerts-enabled"
            value={preferences.enabled}
            disabled={!loaded}
            onValueChange={(enabled) => void change({ ...preferences, enabled })}
          />
        }
      />
      {notificationsOff ? (
        <ListRow
          key="notification-settings"
          title={t('liveAlerts.settings.notificationSettings', 'Notification settings')}
          accent
          onPress={() => native.openAppNotificationSettings()}
          testID="live-alerts-notifications-settings"
        />
      ) : null}
      {promotionBlocked(capabilities) ? (
        <ListRow
          key="promotion-settings"
          title={t('liveAlerts.settings.allowLiveUpdates', 'Allow Live Updates')}
          subtitle={t('liveAlerts.settings.promotionOff', 'Live Updates are off for Orca')}
          accent
          onPress={() => native.openPromotionSettings()}
          testID="live-alerts-promotion-settings"
        />
      ) : null}
      <ListRow
        key="battery-settings"
        title={t('liveAlerts.settings.batterySettings', 'Battery settings')}
        subtitle={batteryHint}
        accent
        onPress={() => native.openAppDetailsSettings()}
        testID="live-alerts-battery-settings"
      />
    </SettingsSection>
  )
}

/** The live agent status settings: Android only, and only in builds with the native module. */
export function LiveAlertsSettingsSection() {
  return liveAlertsNative ? <LiveAlertsSettingsPanel native={liveAlertsNative} /> : null
}
