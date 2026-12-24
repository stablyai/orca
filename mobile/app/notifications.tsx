import { useState } from 'react'
import { NotificationDisplayTest } from '../src/settings/notification-display-test'
import { NativeNotificationDeliverySettings } from '../src/settings/native-notification-delivery-settings'
import { useRouter } from 'expo-router'
import NotificationsScreen from '../src/settings/notification-settings-screen'
import { nativeNotificationSettingsOperations } from '../src/settings/native-notification-settings-operations'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'

export default function NativeNotificationsRoute() {
  const t = useMobileTranslation()
  const router = useRouter()
  const [localOnly, setLocalOnly] = useState(false)
  return (
    <NotificationsScreen
      operations={nativeNotificationSettingsOperations}
      onBack={() => router.back()}
      description={
        localOnly
          ? t(
              'app.notifications.localOnlyDescription',
              'Get agent alerts while this app is connected to your computer, over Wi-Fi, VPN or relay.'
            )
          : t(
              'app.notifications.description',
              'Get agent alerts even when the app is closed. Delivered through Orca’s push service and Apple or Google.'
            )
      }
    >
      {(enabled) => (
        <>
          <NativeNotificationDeliverySettings enabled={enabled} onLocalOnlyChange={setLocalOnly} />
          <NotificationDisplayTest onTroubleshoot={() => router.push('/troubleshoot')} />
        </>
      )}
    </NotificationsScreen>
  )
}
