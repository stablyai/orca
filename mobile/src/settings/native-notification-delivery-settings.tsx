import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useAppReturn } from '../navigation/use-app-return'
import { useAppScreenFocus } from '../navigation/use-app-screen-focus'
import { NotificationDeliverySection } from '../notifications/delivery-policy/NotificationDeliverySection'
import type { NotificationDeliveryPreferences } from '../notifications/delivery-policy/notification-delivery-preferences'
import { readNotificationDelivery, saveNotificationDelivery } from './notification-delivery-store'
import { useRemotePushCapableHosts } from '../notifications/push-registration/use-remote-push-capable-hosts'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Presence } from '../components/motion/AutoHeight'
import { triggerError } from '../platform/haptics/haptics'
import { SettingsNote, SettingsSection } from './settings-screen-frame'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'

export function NativeNotificationDeliverySettings({
  enabled,
  children
}: {
  enabled: boolean
  /** Drawn under the choices once they are read, so they never push it down. */
  children: ReactNode
}) {
  const t = useMobileTranslation()
  // Null until read, so a switch never shows a choice that isn't the person's.
  const [delivery, setDelivery] = useState<NotificationDeliveryPreferences | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refreshRevision = useRef(0)
  const stored = useRef<NotificationDeliveryPreferences | null>(null)
  const latestSave = useRef(0)
  const savesInFlight = useRef(0)
  const support = useRemotePushCapableHosts()
  const refresh = useCallback(async () => {
    if (savesInFlight.current > 0) {
      return
    }
    const revision = ++refreshRevision.current
    try {
      const value = await readNotificationDelivery()
      if (revision !== refreshRevision.current) {
        return
      }
      stored.current = value
      setDelivery(value)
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
    const save = ++latestSave.current
    refreshRevision.current += 1
    savesInFlight.current += 1
    setDelivery(value)
    setError(null)
    try {
      await saveNotificationDelivery(value)
      stored.current = value
    } catch {
      // A newer choice is on its way and has its own answer.
      if (save === latestSave.current) {
        triggerError()
        setDelivery(stored.current)
        setError(
          t(
            'settings.nativeNotificationDeliverySettings.saveFailed',
            'Could not save delivery settings. Try again.'
          )
        )
      }
    } finally {
      savesInFlight.current -= 1
    }
  }
  if (!delivery && !error) {
    return null
  }
  return (
    <>
      <Presence>
        {enabled && delivery ? (
          <NotificationDeliverySection value={delivery} onChange={(value) => void change(value)} />
        ) : null}
      </Presence>
      <Presence>{enabled && error ? <SettingsNote error>{error}</SettingsNote> : null}</Presence>
      <Presence>
        {!enabled || !support.resolved || support.supported ? null : support.outdatedHostIds
            .length > 0 ? (
          <SettingsSection>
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
          </SettingsSection>
        ) : (
          <SettingsNote>
            {t(
              'settings.nativeNotificationDeliverySettings.updateDesktopHint',
              'Pair a computer with the latest Orca to get notifications on this phone.'
            )}
          </SettingsNote>
        )}
      </Presence>
      {children}
    </>
  )
}
