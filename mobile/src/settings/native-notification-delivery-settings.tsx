import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { NotificationDeliverySection } from '../notifications/delivery-policy/NotificationDeliverySection'
import {
  DEFAULT_NOTIFICATION_DELIVERY,
  readNotificationDeliveryPreferences,
  type NotificationDeliveryPreferences
} from '../notifications/delivery-policy/notification-delivery-preferences'
import { setNotificationDeliveryPreferences } from '../notifications/push-registration'
import { subscribeRemotePushRegistrations } from '../notifications/push-registration/remote-push-consent'
import { readRemotePushHostRegistrations } from '../storage/preferences'
import { useRemotePushCapableHosts } from '../notifications/push-registration/use-remote-push-capable-hosts'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from './settings-screen-frame'
import { ListGroup } from '../components/list/ListGroup'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'

export function NativeNotificationDeliverySettings({
  enabled,
  onLocalOnlyChange
}: {
  enabled: boolean
  onLocalOnlyChange?: (localOnly: boolean) => void
}) {
  const t = useMobileTranslation()
  const [delivery, setDelivery] = useState(DEFAULT_NOTIFICATION_DELIVERY)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refreshRevision = useRef(0)
  const saveInProgress = useRef(false)
  const support = useRemotePushCapableHosts()
  // Null while unknown: an unreadable list must not read as no desktop still registered for push.
  const [remotePushHostCount, setRemotePushHostCount] = useState<number | null>(null)
  const refreshRemotePushHosts = useCallback(async () => {
    const records = await readRemotePushHostRegistrations().catch(() => null)
    setRemotePushHostCount(
      records && new Set([...records.registeredHostIds, ...records.pendingUnregisterHostIds]).size
    )
  }, [])
  useEffect(() => {
    onLocalOnlyChange?.(delivery.localOnly)
  }, [delivery.localOnly, onLocalOnlyChange])
  useEffect(() => {
    void refreshRemotePushHosts()
    return subscribeRemotePushRegistrations(() => void refreshRemotePushHosts())
  }, [refreshRemotePushHosts])
  const refresh = useCallback(async () => {
    if (saveInProgress.current) {
      return
    }
    const revision = ++refreshRevision.current
    try {
      // Edits submit the whole record, so fallback defaults must never become editable.
      const value = await readNotificationDeliveryPreferences()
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
      void refreshRemotePushHosts()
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
      <NotificationDeliverySection
        value={delivery}
        remotePushHostCount={remotePushHostCount}
        localOnlyRowOnly={!enabled}
        disabled={!loaded || saving}
        onChange={(value) => void change(value)}
      />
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
