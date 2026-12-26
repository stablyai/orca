import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import {
  deviceTimeZone,
  type BotLookAround
} from '../../../../../shared/bots/look-around/bot-look-around'
import {
  LOOK_AROUND_INTERVAL_CHOICES,
  type LookAroundCustom
} from '../../../../../shared/bots/look-around/bot-look-around-custom'
import {
  formatTidyUpTime,
  TIDY_UP_TIME_PATTERN,
  tidyUpTimeChoices
} from '../../../../../shared/bots/soul-memory/bot-tidy-up'
import { SettingsRow } from '../form-controls/SettingsFormControls'

const clock = (time: string): string =>
  formatTidyUpTime(time, (date, options) => uiDateTimeFormat(options).format(date))

/** Half-hour choices, plus the saved time when it is not one, so a time set elsewhere stays selectable. */
function timeChoices(current: string, keep: (time: string) => boolean): string[] {
  return tidyUpTimeChoices(current).filter((time) => time === current || keep(time))
}

/** The interval and hours of a custom schedule. Each list holds only times that keep the window
 *  valid (start before end, same day), so the saved schedule is never one the host refuses. */
export function BotLookAroundCustomRows({
  custom,
  onChange
}: {
  custom: LookAroundCustom
  onChange: (next: Partial<LookAroundCustom>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intervals = LOOK_AROUND_INTERVAL_CHOICES.some(
    (minutes) => minutes === custom.intervalMinutes
  )
    ? [...LOOK_AROUND_INTERVAL_CHOICES]
    : [...LOOK_AROUND_INTERVAL_CHOICES, custom.intervalMinutes].sort((a, b) => a - b)
  const intervalLabel = (minutes: number): string =>
    minutes === 60
      ? t('settings.bots.lookAround.intervalHour', 'Every hour')
      : minutes % 60 === 0
        ? t('settings.bots.lookAround.intervalHours', 'Every {{hours}} hours', {
            hours: minutes / 60
          })
        : t('settings.bots.lookAround.intervalMinutes', 'Every {{minutes}} minutes', { minutes })
  return (
    <>
      <SettingsRow
        label={t('settings.bots.lookAround.interval', 'Repeat')}
        control={
          <Select
            value={String(custom.intervalMinutes)}
            onValueChange={(value) => onChange({ intervalMinutes: Number(value) })}
          >
            <SelectTrigger
              size="sm"
              className="w-64 max-w-full"
              aria-label={t('settings.bots.lookAround.interval', 'Repeat')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              {intervals.map((minutes) => (
                <SelectItem key={minutes} value={String(minutes)}>
                  {intervalLabel(minutes)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={t('settings.bots.lookAround.window', 'Between')}
        description={t(
          'settings.bots.lookAround.windowDescription',
          'From the first time to the second, the same day. Each look may start up to 20 minutes later.'
        )}
        control={
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Select
              value={custom.from}
              onValueChange={(value) => {
                if (TIDY_UP_TIME_PATTERN.test(value)) {
                  onChange({ from: value })
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="min-w-[122px] max-w-full"
                aria-label={t('settings.bots.lookAround.from', 'From')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end" className="max-h-[234px]">
                {timeChoices(custom.from, (time) => time < custom.to).map((time) => (
                  <SelectItem key={time} value={time}>
                    {clock(time)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-muted-foreground">
              {t('settings.bots.lookAround.windowTo', 'to')}
            </span>
            <Select
              value={custom.to}
              onValueChange={(value) => {
                if (TIDY_UP_TIME_PATTERN.test(value)) {
                  onChange({ to: value })
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="min-w-[122px] max-w-full"
                aria-label={t('settings.bots.lookAround.to', 'To')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end" className="max-h-[234px]">
                {timeChoices(custom.to, (time) => time > custom.from).map((time) => (
                  <SelectItem key={time} value={time}>
                    {clock(time)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      />
    </>
  )
}

/** The zone the hours are read in, and a way to move them to this computer's. */
export function BotLookAroundZoneRow({
  setting,
  hostTimeZone,
  canSet,
  onUseDevice
}: {
  setting: BotLookAround
  /** The zone the host reports reading the hours in; the host computer's when none is saved. */
  hostTimeZone: string | undefined
  canSet: boolean
  onUseDevice: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const device = deviceTimeZone()
  const zone = setting.timeZone ?? hostTimeZone
  if (!zone) {
    return null
  }
  return (
    <SettingsRow
      label={t('settings.bots.lookAround.timeZone', 'Time zone')}
      description={
        setting.timeZone
          ? t('settings.bots.lookAround.timeZoneSaved', 'The hours above are read on this clock.')
          : t(
              'settings.bots.lookAround.timeZoneHost',
              'Not saved yet, so the hours follow the computer running this bot.'
            )
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground">{zone}</span>
          {canSet && setting.timeZone !== device ? (
            <Button variant="outline" size="sm" onClick={onUseDevice}>
              {t('settings.bots.lookAround.useMyTimeZone', 'Use {{zone}}', { zone: device })}
            </Button>
          ) : null}
        </div>
      }
    />
  )
}
