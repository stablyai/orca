import { useState, useCallback, useRef, type ReactNode } from 'react'
import { useAppReturn } from '../navigation/use-app-return'
import { useAppScreenFocus } from '../navigation/use-app-screen-focus'
import type { NotificationSettingsOperations } from './notification-settings-operations'
import { ListRow } from '../components/list/ListGroup'
import type { NotificationPermissionState } from '../notifications/delivery-policy/notification-permissions'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { Presence } from '../components/motion/AutoHeight'
import { triggerError } from '../platform/haptics/haptics'
import { SettingsNote, SettingsScreen, SettingsSection } from './settings-screen-frame'

export default function NotificationsScreen({
  operations,
  onBack,
  description,
  children
}: {
  operations: NotificationSettingsOperations
  onBack: () => void
  description?: string
  children?: (enabled: boolean) => ReactNode
}) {
  const t = useMobileTranslation()
  const savingRef = useRef(false)
  const requestRevision = useRef(0)
  const [error, setError] = useState<string | null>(null)
  // Null until read: a switch drawn off that then turns itself on says alerts were off.
  const [stored, setStored] = useState<{
    enabled: boolean
    permission: NotificationPermissionState
  } | null>(null)
  // The answer being asked for; the switch shows it before the permission prompt and the save.
  const [asked, setAsked] = useState<boolean | null>(null)
  const wanted = useRef(false)

  const refreshSettings = useCallback(async () => {
    if (savingRef.current) {
      return
    }
    const revision = ++requestRevision.current
    try {
      const [enabled, permission] = await Promise.all([
        operations.preference(),
        operations.permission()
      ])
      if (revision === requestRevision.current) {
        setStored({ enabled: enabled.enabled, permission })
        setError(null)
      }
    } catch {
      if (revision === requestRevision.current) {
        setError(
          t(
            'settings.notificationSettingsScreen.loadFailed',
            'Could not load notification settings. Try again.'
          )
        )
      }
    }
  }, [operations, t])

  useAppScreenFocus(
    useCallback(() => {
      void refreshSettings()
      return () => {
        requestRevision.current += 1
      }
    }, [refreshSettings])
  )

  useAppReturn(refreshSettings)

  const togglePush = async (value: boolean) => {
    wanted.current = value
    setAsked(value)
    setError(null)
    if (savingRef.current) {
      return
    }
    savingRef.current = true
    requestRevision.current += 1
    try {
      let next: boolean
      do {
        next = wanted.current
        const permission = await operations.permission(next)
        setStored((held) => held && { ...held, permission })
        const saved = await operations.preference(next && permission.granted)
        setStored({ enabled: saved.enabled, permission })
      } while (wanted.current !== next)
    } catch {
      triggerError()
      setError(
        t(
          'settings.notificationSettingsScreen.saveFailed',
          'Could not save notification settings. Try again.'
        )
      )
    } finally {
      savingRef.current = false
      setAsked(null)
    }
  }

  const switchEnabled = asked ?? (stored !== null && stored.enabled && stored.permission.granted)
  const readFailed = stored === null && error !== null
  const notificationsBlocked = stored?.permission.status === 'denied'
  const hint = notificationsBlocked
    ? t(
        'settings.notificationSettingsScreen.notificationsBlocked',
        'Notifications are disabled in system settings.'
      )
    : (description ??
      t(
        'settings.notificationSettingsScreen.description',
        'Get notified on this device when an agent needs your input or finishes a task.'
      ))

  const openSystemSettings = () =>
    void operations
      .openSettings()
      .catch(() =>
        setError(
          t(
            'settings.notificationSettingsScreen.openSettingsFailed',
            'Could not open system settings. Try again.'
          )
        )
      )

  return (
    <SettingsScreen
      title={t('settings.notificationSettingsScreen.title', 'Notifications')}
      onBack={onBack}
    >
      <SettingsSection
        first
        footer={
          <>
            <SettingsNote>{hint}</SettingsNote>
            <Presence>{error ? <SettingsNote error>{error}</SettingsNote> : null}</Presence>
          </>
        }
      >
        <ListRow
          key="enabled"
          title={t(
            'settings.notificationSettingsScreen.enableNotifications',
            'Enable notifications'
          )}
          accessory={
            stored ? (
              <MobileSwitch
                value={switchEnabled}
                testID="notification-enabled"
                accessibilityLabel={t(
                  'settings.notificationSettingsScreen.enableNotifications',
                  'Enable notifications'
                )}
                disabled={notificationsBlocked}
                onValueChange={(v) => void togglePush(v)}
              />
            ) : undefined
          }
          value={readFailed ? t('common.retry', 'Retry') : undefined}
          onPress={readFailed ? () => void refreshSettings() : undefined}
        />
        {notificationsBlocked ? (
          <ListRow
            key="systemSettings"
            title={t('settings.notificationSettingsScreen.openSettings', 'Open Settings')}
            testID="notification-system-settings"
            onPress={openSystemSettings}
          />
        ) : null}
      </SettingsSection>
      {stored || error ? children?.(switchEnabled) : null}
    </SettingsScreen>
  )
}
