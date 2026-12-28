import { Hand } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  NotificationSettingToggle,
  type NotificationSettingToggleProps
} from './NotificationSettingToggle'

type ToggleProps = Pick<NotificationSettingToggleProps, 'checked' | 'disabled' | 'onToggle'>

export function UserAttentionToggle(props: ToggleProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <NotificationSettingToggle
      {...props}
      icon={<Hand className="size-4" />}
      label={t('settings.notifications.userAttention.label', 'Hook or script asks for you')}
      description={t(
        'settings.notifications.userAttention.description',
        'A hook or script runs “orca attention set” on an agent’s terminal.'
      )}
    />
  )
}
