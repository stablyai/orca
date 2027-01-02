import { useId } from 'react'
import {
  TOAST_DURATIONS,
  type ToastDuration
} from '#shared/notifications/notification-settings-types'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { clearToastHistory, useToastHistory } from '@/lib/toasts/toast-history'
import { Button } from '../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getInAppNotificationEntries } from './local-notifications-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'

const TIME_FORMAT = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const

export function InAppNotifications({
  duration,
  onChange
}: {
  duration: ToastDuration | undefined
  onChange: (duration: ToastDuration) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const entries = useToastHistory()
  const timeFormat = uiDateTimeFormat(TIME_FORMAT, useIntlLocale())
  const [timing, history] = getInAppNotificationEntries(t)
  return (
    <SettingsGroup title={t('settings.notifications.inApp.title', 'In-app notifications')}>
      <SearchableSetting {...timing} id={timing.settingsSearchTargetId}>
        <SettingsRow
          labelId={labelId}
          label={timing.title}
          description={timing.description}
          control={
            <Select
              value={duration ?? 'default'}
              onValueChange={(value) => {
                const option = TOAST_DURATIONS.find((choice) => choice === value)
                if (option) {
                  onChange(option)
                }
              }}
            >
              <SelectTrigger size="sm" aria-labelledby={labelId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TOAST_DURATIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option === 'default'
                      ? t('settings.notifications.inApp.default', 'Default (4 seconds)')
                      : option === 'manual'
                        ? t('settings.notifications.inApp.manual', 'Until dismissed')
                        : t('settings.notifications.inApp.seconds', '{{seconds}} seconds', {
                            seconds: option
                          })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SearchableSetting>
      <SearchableSetting {...history} id={history.settingsSearchTargetId}>
        <SettingsRow
          label={history.title}
          description={history.description}
          control={
            <Button
              variant="ghost"
              size="sm"
              disabled={!entries.length}
              onClick={clearToastHistory}
            >
              {t('settings.notifications.inApp.clear', 'Clear history')}
            </Button>
          }
        />
        {entries.length === 0 ? (
          <p className="pb-3 text-sm text-muted-foreground">
            {t('settings.notifications.inApp.empty', 'No notifications yet')}
          </p>
        ) : (
          <ol
            aria-label={history.title}
            className="scrollbar-sleek max-h-64 divide-y divide-border overflow-y-auto border-t border-border text-sm"
          >
            {entries.map(({ id, time, title, description }) => (
              <li key={id} className="flex items-start gap-3 py-3">
                <div className="min-w-0 grow whitespace-pre-wrap wrap-anywhere select-text">
                  {title && <p className="font-medium">{title}</p>}
                  {description && <p className="text-muted-foreground">{description}</p>}
                </div>
                <time
                  className="shrink-0 text-xs text-muted-foreground tabular-nums"
                  dateTime={new Date(time).toISOString()}
                >
                  {timeFormat.format(time)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </SearchableSetting>
    </SettingsGroup>
  )
}
