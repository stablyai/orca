import { botCodedText } from '../../../../../shared/bots/bot-failure-copy'
import { useState } from 'react'
import { BotTidyUpReview, tidyUpRunMeta } from '@/components/bots/BotTidyUpReview'
import { useBotTidyUp } from '@/components/bots/use-bot-tidy-up'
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
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_TIDY_UP_TIME_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { tidyUpSupported, type Bot } from '../../../../../shared/bot-types'
import { lookAroundSupported } from '../../../../../shared/bots/bot-look-around'
import {
  botTidyUp,
  formatTidyUpTime,
  TIDY_UP_EVERY_CHOICES,
  TIDY_UP_TIME_PATTERN,
  tidyUpChangeCount,
  tidyUpTimeChoices,
  type BotTidyUp,
  type TidyUpEvery
} from '../../../../../shared/bots/bot-tidy-up'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { Switch } from '@/components/ui/switch'
import { SettingsRow, SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import { BotTimeZoneRow } from './BotTimeZoneRow'

function isEvery(value: string): value is TidyUpEvery {
  return TIDY_UP_EVERY_CHOICES.some((choice) => choice === value)
}

const formatTime = (at: string): string =>
  formatTidyUpTime(at, (date, options) => uiDateTimeFormat(options).format(date))

/** Settings › Bots › Memory upkeep: the scheduled Tidy-up, its last run, and Tidy now. */
export function BotTidyUpSection({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const setting = botTidyUp(bot)
  const supportsTime = useBotHostHas(bot.hostId, BOTS_TIDY_UP_TIME_RUNTIME_CAPABILITY)
  const { view, tidyNow, undo } = useBotTidyUp(bot)
  const [reviewing, setReviewing] = useState(false)
  // Only the changed field, so quick edits never undo each other.
  const change = (next: Partial<BotTidyUp>): void => {
    void update({ tidyUp: next })
  }
  if (!tidyUpSupported(bot.agent)) {
    return null
  }
  const everyLabel = (every: TidyUpEvery): string =>
    every === 'night'
      ? t('settings.bots.tidyUp.everyDay', 'Every day')
      : t('settings.bots.tidyUp.everySevenDays', 'Every 7 days')
  const timeChoices = tidyUpTimeChoices(setting.at)
  const last = view?.last ?? null
  return (
    <section className="space-y-1 wrap-anywhere">
      <SettingsSubsectionHeader
        className="flex-nowrap pb-2"
        title={t('settings.bots.tidyUp.title', 'Memory upkeep')}
        description={
          setting.on
            ? t('settings.bots.tidyUp.subtitle', 'Tidies memory when there are new chats.')
            : t('bots.settingsPage.off', 'Off')
        }
        action={
          <Switch
            checked={setting.on}
            onCheckedChange={() => change({ on: !setting.on })}
            aria-label={t('settings.bots.tidyUp.title', 'Memory upkeep')}
          />
        }
      />
      {view?.turnedOff || !setting.on ? (
        <p className="text-xs text-muted-foreground">
          {view?.turnedOff
            ? t(
                'settings.bots.tidyUp.turnedOff',
                'Turned off after 10 tidy-ups in a row failed. Last: {{error}}',
                { error: botCodedText(view.turnedOff, view.turnedOffFailure, t) }
              )
            : t(
                'settings.bots.tidyUp.onDescription',
                'Merge duplicates, flag changes, organize topics and move old notes to memory/archive.md. Only memory files change.'
              )}
        </p>
      ) : null}
      {setting.on ? (
        <>
          <SettingsRow
            label={t('settings.bots.tidyUp.schedule', 'Schedule')}
            description={
              setting.timezone
                ? undefined
                : t('settings.bots.tidyUp.usesComputerClock', 'Uses the computer’s clock.')
            }
            control={
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Select
                  value={setting.every}
                  onValueChange={(value) => {
                    if (isEvery(value)) {
                      change({ every: value })
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="min-w-[138px] max-w-full"
                    aria-label={t('settings.bots.tidyUp.repeat', 'Repeat')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    {TIDY_UP_EVERY_CHOICES.map((choice) => (
                      <SelectItem key={choice} value={choice}>
                        {everyLabel(choice)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-muted-foreground">
                  {t('settings.bots.tidyUp.after', 'after')}
                </span>
                <Select
                  value={setting.at}
                  disabled={!supportsTime}
                  onValueChange={(value) => {
                    if (TIDY_UP_TIME_PATTERN.test(value)) {
                      change({ at: value })
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="min-w-[122px] max-w-full"
                    aria-label={t('settings.bots.tidyUp.runAfter', 'Run after')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end" className="max-h-[234px]">
                    {timeChoices.map((time) => (
                      <SelectItem key={time} value={time}>
                        {formatTime(time)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            }
          />
          <BotTimeZoneRow
            bot={bot}
            description={
              lookAroundSupported(bot.agent)
                ? t('settings.bots.timeZone.lookAroundToo', 'Also applies to Look around.')
                : undefined
            }
            update={update}
          />
          <SettingsRow
            label={t('settings.bots.tidyUp.lastTidied', 'Last tidied')}
            description={
              <>
                {last ? (
                  <>
                    {tidyUpRunMeta(last, false)}
                    {' · '}
                    {t('settings.bots.tidyUp.changes', '{{count}} changes', {
                      count: tidyUpChangeCount(last),
                      defaultValue_one: '{{count}} change'
                    })}
                    {' · '}
                    <button
                      type="button"
                      className="underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setReviewing(true)}
                    >
                      {t('settings.bots.tidyUp.review', 'Review')}
                    </button>
                  </>
                ) : (
                  t('settings.bots.tidyUp.neverAnyTime', 'Not yet. The first runs after new chats.')
                )}
                {view?.error && !view.turnedOff ? (
                  <>
                    <br />
                    {botCodedText(view.error, view.failure, t)}
                  </>
                ) : null}
              </>
            }
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={view?.running === true || bot.paused}
                onClick={() => void tidyNow()}
              >
                {view?.running
                  ? t('settings.bots.tidyUp.tidying', 'Tidying…')
                  : t('settings.bots.tidyUp.now', 'Tidy now')}
              </Button>
            }
          />
        </>
      ) : null}
      {last ? (
        <BotTidyUpReview
          run={last}
          open={reviewing}
          onOpenChange={setReviewing}
          onUndo={() => last.rowId && void undo(last.rowId)}
        />
      ) : null}
    </section>
  )
}
