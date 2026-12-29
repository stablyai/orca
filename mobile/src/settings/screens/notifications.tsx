import { LiveActivitySettings } from '../../live-activities/live-activity-settings'
import { NotificationDisplayTest } from '../notification-display-test'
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
        <>
          <NativeNotificationDeliverySettings enabled={enabled} />
          <LiveActivitySettings />
          <NotificationDisplayTest onTroubleshoot={() => router.push('/troubleshoot')} />
        </>
      )}
    </NotificationsScreen>
  )
}
