import { NotificationDisplayTest } from '../notification-display-test'
import { LiveAlertsSettingsSection } from '../../live-alerts/LiveAlertsSettingsSection'
import { NativeNotificationDeliverySettings } from '../native-notification-delivery-settings'
import { useRouteHandoff } from '../../navigation/route-handoff'
import NotificationsScreen from '../notification-settings-screen'
import { nativeNotificationSettingsOperations } from '../native-notification-settings-operations'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export default function NotificationSettingsPage() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  return (
    <NotificationsScreen
      operations={nativeNotificationSettingsOperations}
      onBack={() => router.back()}
      description={t(
        'app.notifications.description',
        'Get agent alerts even when the app is closed. Delivered through Orca’s push service and Apple or Google.'
      )}
    >
      {(enabled) => (
        <NativeNotificationDeliverySettings enabled={enabled}>
          <LiveAlertsSettingsSection />
          <NotificationDisplayTest onTroubleshoot={() => router.push('/troubleshoot')} />
        </NativeNotificationDeliverySettings>
      )}
    </NotificationsScreen>
  )
}
