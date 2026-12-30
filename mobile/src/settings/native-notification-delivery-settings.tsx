import { useCallback, useRef, useState } from 'react'
import { useAppReturn } from '../navigation/use-app-return'
import { useAppScreenFocus } from '../navigation/use-app-screen-focus'
import { NotificationDeliverySection } from '../notifications/delivery-policy/NotificationDeliverySection'
import {
  DEFAULT_NOTIFICATION_DELIVERY,
  type NotificationDeliveryPreferences
} from '../notifications/delivery-policy/notification-delivery-preferences'
import { readNotificationDelivery, saveNotificationDelivery } from './notification-delivery-store'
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
      const value = await readNotificationDelivery()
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
  useAppScreenFocus(
    useCallback(() => {
      void refresh()
    }, [refresh])
  )
  useAppReturn(refresh)
  const change = async (value: NotificationDeliveryPreferences) => {
    if (saveInProgress.current) {
      return
    }
    saveInProgress.current = true
    refreshRevision.current += 1
    setSaving(true)
    setError(null)
    try {
      await saveNotificationDelivery(value)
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
            'Pair a computer with the latest Orca to get notifications on this phone.'
          )}
        </SettingsNote>
      ) : null}
    </>
  )
}
