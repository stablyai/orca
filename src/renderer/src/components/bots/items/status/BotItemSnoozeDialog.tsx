// The Snooze until dialog: presets first, then a month grid and a quarter-hour time for a custom wake.
import { useId } from 'react'
import { CalendarDays, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { MonthCalendar } from '@/components/ui/month-calendar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import {
  BOT_ITEM_SNOOZE_DEFAULT_MINUTES,
  botItemSnoozeAt,
  botItemSnoozeDayRange,
  botItemSnoozePickerPresets,
  botItemSnoozePresetName,
  botItemSnoozePresetUntil,
  botItemSnoozeSlotOn,
  botItemSnoozeSlots
} from '#shared/bots/items/bot-item-snooze'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { useBotItemOffline } from '../bot-item-offline-context'

const rowClass =
  'flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50'

export type SnoozePicker = { picking: boolean; day: Date; minutes: number }

export function initialSnoozePicker(): SnoozePicker {
  const now = new Date()
  return {
    picking: false,
    day: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1),
    minutes: BOT_ITEM_SNOOZE_DEFAULT_MINUTES
  }
}

export function BotItemSnoozeDialog({
  open,
  picker,
  onChange,
  onSnooze,
  onCloseAutoFocus,
  onClose
}: {
  open: boolean
  picker: SnoozePicker
  onChange: (picker: SnoozePicker) => void
  onSnooze: (until: number) => void
  onCloseAutoFocus?: (event: Event) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const now = useNow(30_000, open)
  const timeLabel = useId()
  const summary = useId()
  const { picking, day, minutes } = picker
  const range = botItemSnoozeDayRange(now)
  const pickedDay = day < range.first ? range.first : day > range.last ? range.last : day
  // A time that has passed on the chosen day rolls forward to the next open slot.
  const slot = botItemSnoozeSlotOn(pickedDay, minutes, now)
  const until = slot === null ? null : botItemSnoozeAt(pickedDay, slot)
  const slotLabel = uiDateTimeFormat({ hour: 'numeric', minute: '2-digit' })
  const submit = (): void => {
    if (offline) {
      return
    }
    if (until !== null) {
      onSnooze(until)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        density="responsive"
        size="confirm"
        showCloseButton
        scrollable
        className="max-w-[min(340px,calc(100%-2rem))] scroll-py-3 sm:max-w-[340px] [@media(max-height:460px)]:max-h-[calc(100dvh-1.5rem)]"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t('bots.items.snooze.pickTitle', 'Snooze until')}</DialogTitle>
        </DialogHeader>
        {picking ? (
          <form
            className="flex flex-col gap-3 [@media(max-height:460px)]:gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            <MonthCalendar
              compactOnShortScreens
              autoFocus
              selected={pickedDay}
              onSelect={(day) => onChange({ ...picker, day })}
              today={new Date(now)}
              min={range.first}
              max={range.last}
            />
            <div className="flex h-8 items-center justify-between gap-2">
              <span id={timeLabel} className="text-sm">
                {t('bots.items.snooze.time', 'Time')}
              </span>
              <Select
                value={slot === null ? undefined : String(slot)}
                onValueChange={(value) => onChange({ ...picker, minutes: Number(value) })}
              >
                <SelectTrigger size="sm" className="w-32" aria-labelledby={timeLabel}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-64">
                  {botItemSnoozeSlots(pickedDay, now).map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {slotLabel.format(botItemSnoozeAt(pickedDay, option))}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter
              className="[@media(max-height:460px)]:mt-0"
              start={
                until === null ? null : (
                  <span id={summary} className="text-sm text-muted-foreground tabular-nums">
                    {formatBotItemSnoozeTime(until, now)}
                  </span>
                )
              }
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onChange({ ...picker, picking: false })}
              >
                {t('bots.items.snooze.back', 'Back')}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={offline || until === null}
                aria-describedby={until === null ? undefined : summary}
              >
                {t('bots.items.snooze.menu', 'Snooze')}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="-mx-2 flex flex-col gap-0.5">
            {botItemSnoozePickerPresets(now).map((preset, index) => (
              <button
                key={preset.id}
                type="button"
                disabled={offline}
                className={rowClass}
                autoFocus={index === 0}
                onClick={() => {
                  if (!offline) {
                    onSnooze(botItemSnoozePresetUntil(preset))
                  }
                }}
              >
                <span className="flex-1">{botItemSnoozePresetName(preset, t)}</span>
                <span className="text-muted-foreground tabular-nums">
                  {formatBotItemSnoozeTime(preset.at, now)}
                </span>
              </button>
            ))}
            <Separator className="my-1" />
            <button
              type="button"
              className={rowClass}
              onClick={() => onChange({ ...picker, picking: true })}
            >
              <CalendarDays className="size-4 text-muted-foreground" />
              <span className="flex-1">{t('bots.items.snooze.pickCustom', 'Custom time')}</span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
