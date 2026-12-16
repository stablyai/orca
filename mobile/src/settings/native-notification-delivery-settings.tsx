import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { NotificationDeliverySection } from '../notifications/delivery-policy/NotificationDeliverySection'
import {
  DEFAULT_NOTIFICATION_DELIVERY,
  loadNotificationDeliveryPreferences,
  type NotificationDeliveryPreferences
} from '../notifications/delivery-policy/notification-delivery-preferences'
import { setNotificationDeliveryPreferences } from '../notifications/push-registration'
import { useRemotePushCapableHosts } from '../notifications/push-registration/use-remote-push-capable-hosts'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from './settings-screen-frame'
import { ListGroup } from '../components/list/ListGroup'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'

export function NativeNotificationDeliverySettings({ enabled }: { enabled: boolean }) {
  const t = useMobileTranslation()
  const [delivery, setDelivery] = useState(DEFAULT_NOTIFICATION_DELIVERY)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refreshRevision = useRef(0)
  const saveInProgress = useRef(false)
  const support = useRemotePushCapableHosts()
  const refresh = useCallback(async () => {
    if (saveInProgress.current) {
      return
    }
    const revision = ++refreshRevision.current
    try {
      const value = await loadNotificationDeliveryPreferences()
      if (revision !== refreshRevision.current) {
        return
      }
      setDelivery(value)
      setLoaded(true)
      setError(null)
    } catch {
      if (revision !== refreshRevision.current) {
        return
      }
      setError(
        t(
          'settings.nativeNotificationDeliverySettings.loadFailed',
          'Could not load delivery settings. Reopen this screen to retry.'
        )
      )
    }
  }, [t])
  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh])
  )
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refresh()
      }
    })
    return () => subscription.remove()
  }, [refresh])
  const change = async (value: NotificationDeliveryPreferences) => {
    if (saveInProgress.current) {
      return
    }
    saveInProgress.current = true
    refreshRevision.current += 1
    setSaving(true)
    setError(null)
    try {
      await setNotificationDeliveryPreferences(value)
      setDelivery(value)
    } catch {
      setError(
        t(
          'settings.nativeNotificationDeliverySettings.saveFailed',
          'Could not save delivery settings. Try again.'
        )
      )
    } finally {
      saveInProgress.current = false
      setSaving(false)
    }
  }
  return (
    <>
      {enabled ? (
        <NotificationDeliverySection
          value={delivery}
          disabled={!loaded || saving}
          onChange={(value) => void change(value)}
        />
      ) : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {enabled && support.resolved && !support.supported && support.outdatedHostIds.length > 0 ? (
        <ListGroup>
          {support.outdatedHostIds.map((hostId) => (
            <HostUpdateNotice
              key={hostId}
              hostId={hostId}
              variant="row"
              feature={t(
                'settings.nativeNotificationDeliverySettings.needsNewerOrca',
                'Notifications on this phone need a newer version.'
              )}
            />
          ))}
        </ListGroup>
      ) : enabled && support.resolved && !support.supported ? (
        <SettingsNote>
          {t(
            'settings.nativeNotificationDeliverySettings.updateDesktopHint',
            'Pair an updated host to receive notifications on this phone.'
          )}
        </SettingsNote>
      ) : null}
    </>
  )
}
