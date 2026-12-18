import { ListRow } from '../../components/list/ListGroup'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import type { NotificationDeliveryPreferences } from './notification-delivery-preferences'

type Props = {
  value: NotificationDeliveryPreferences
  // Hosts still registered for remote push; they can push until they reconnect or their lease ends.
  remotePushHostCount: number
  disabled?: boolean
  onChange: (value: NotificationDeliveryPreferences) => void
}

export function NotificationDeliverySection({
  value,
  remotePushHostCount,
  disabled,
  onChange
}: Props) {
  const t = useMobileTranslation()
  const row = (key: keyof NotificationDeliveryPreferences, label: string, hint?: string) => (
    <ListRow
      key={key}
      title={label}
      subtitle={hint}
      accessory={
        <MobileSwitch
          accessibilityLabel={label}
          testID={`notification-${key}`}
          value={value[key]}
          disabled={disabled}
          onValueChange={(enabled) => onChange({ ...value, [key]: enabled })}
        />
      }
    />
  )
  return (
    <SettingsSection
      footer={
        value.localOnly && remotePushHostCount > 0
          ? t(
              'notifications.notificationDeliverySection.localOnlyPendingFooter',
              'Desktops still registered for push: {{hosts}}. Each one can still send alerts through Apple or Google push until it connects to this phone again, or for up to 7 days after you last opened this app.',
              { hosts: remotePushHostCount }
            )
          : value.localOnly
            ? t(
                'notifications.notificationDeliverySection.localOnlyFooter',
                'Alerts arrive only while this app is connected to your computer, over Wi-Fi, VPN or relay. Nothing goes through Apple or Google push.'
              )
            : t(
                'notifications.notificationDeliverySection.pauseFooter',
                'Alerts pause after 7 days without opening this app.'
              )
      }
    >
      {row(
        'onlyWhenDesktopAway',
        t(
          'notifications.notificationDeliverySection.onlyWhenAwayFromComputer',
          'Only when I’m away'
        ),
        t('notifications.notificationDeliverySection.awayHint', 'Idle for 3 minutes or locked')
      )}
      {row(
        'onlyWhenAgentNeedsInput',
        t(
          'notifications.notificationDeliverySection.onlyWhenAgentNeedsInput',
          'Only when an agent needs me'
        ),
        t('notifications.notificationDeliverySection.needsMeHint', 'Permissions and questions only')
      )}
      {row('sound', t('notifications.notificationDeliverySection.sound', 'Notification sound'))}
      {row(
        'suppressWhileViewing',
        t(
          'notifications.notificationDeliverySection.notWhileViewing',
          'Not for the workspace I’m viewing'
        )
      )}
      {row(
        'localOnly',
        t('notifications.notificationDeliverySection.localOnly', 'Local notifications only'),
        t(
          'notifications.notificationDeliverySection.localOnlyHint',
          'No push service; only while connected'
        )
      )}
    </SettingsSection>
  )
}
