import { botCodedText } from '../../../../../shared/bots/core/bot-failure-copy'
import { useRef, useState } from 'react'
import { useBotActivity } from '@/components/bots/work/use-bot-activity'
import { lookNow } from '@/components/bots/automations/bot-up-next-actions'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { formatAutomationDateTime } from '@/components/automations/automation-page-parts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_LOOK_AROUND_CUSTOM_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  botLookAround,
  deviceTimeZone,
  LOOK_AROUND_EVERY_CHOICES,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  lookAroundCustomOf,
  lookAroundSupported,
  type LookAroundEvery,
  type UpNextState
} from '../../../../../shared/bots/look-around/bot-look-around'
import {
  lookAroundChoiceLabel,
  type LookAroundClock
} from '../../../../../shared/bots/look-around/bot-look-around-every-label'
import { formatTidyUpTime } from '#shared/bots/soul-memory/bot-tidy-up'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { BotLookAroundCustomRows, BotLookAroundZoneRow } from './BotLookAroundCustomRows'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { Switch } from '@/components/ui/switch'
import { lookAroundLine } from '@/components/bots/settings-view/bot-settings-row-states'
import {
  SettingsRow,
  SettingsSubsectionHeader,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'

const clock: LookAroundClock = (time) =>
  formatTidyUpTime(time, (date, options) => uiDateTimeFormat(options).format(date))

type LookAroundUpdate = NonNullable<BotUpdateParams['updates']['lookAround']>

function isChoice(value: string): value is LookAroundEvery | 'custom' {
  return value === 'custom' || LOOK_AROUND_EVERY_CHOICES.some((choice) => choice === value)
}

/** "Today, 12:04 PM · took 3 min · 4 suggestions", or when the first look comes. */
function lastLookedText(state: UpNextState | undefined, count: number): string {
  if (!state?.lastLookedAt) {
    return state?.nextAt
      ? translate('settings.bots.lookAround.firstLook', 'First look: {{time}}', {
          time: formatAutomationDateTime(state.nextAt)
        })
      : translate(
          'settings.bots.lookAround.notArmed',
          'The first look comes a few hours after your first conversation.'
        )
  }
  const minutes = Math.max(1, Math.round((state.tookMs ?? 0) / 60_000))
  return [
    formatAutomationDateTime(state.lastLookedAt),
    translate('settings.bots.lookAround.took', 'took {{value}} min', { value: minutes }),
    translate('settings.bots.lookAround.suggestions', '{{count}} suggestions', {
      count,
      // Plugin packs written before the plural keys still fall back to the old `{{value}}` copy.
      value: count,
      defaultValue_one: '{{count}} suggestion'
    })
  ].join(' · ')
}

export function BotLookAroundSection({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const setting = botLookAround(bot)
  const { upNext } = useBotActivity(bot)
  const [focus, setFocus] = useState(setting.focus)
  const [savedFocus, setSavedFocus] = useState(setting.focus)
  if (setting.focus !== savedFocus) {
    // Changed elsewhere (the bot, asked in chat): follow it unless the owner is typing.
    setSavedFocus(setting.focus)
    if (focus.trim() === savedFocus) {
      setFocus(setting.focus)
    }
  }
  const supportsCustom = useBotHostHas(bot.hostId, BOTS_LOOK_AROUND_CUSTOM_RUNTIME_CAPABILITY)
  const lastChange = useRef<Promise<unknown>>(null)
  // Only the changed field, so quick edits and the bot's own chat edits never undo each other.
  const change = (next: LookAroundUpdate): void => {
    lastChange.current = update({ lookAround: next })
  }
  // A schedule with no zone takes this computer's; a saved one moves only through "Use <zone>".
  // An older host has no field for it.
  const changeSchedule = (next: LookAroundUpdate): void =>
    change(supportsCustom && !setting.timeZone ? { ...next, timeZone: deviceTimeZone() } : next)
  const typedFocus = focus.trim()
  useSaveBeforeWindowClose(focus, async () => {
    if (typedFocus !== setting.focus) {
      change({ focus: typedFocus })
    }
    // The setting shows a change before the host has it.
    await lastChange.current
  })
  useSaveOnClose(typedFocus !== setting.focus ? () => change({ focus: typedFocus }) : null)

  if (!lookAroundSupported(bot.agent)) {
    return null
  }
  const state = upNext?.state
  const custom = lookAroundCustomOf(setting)
  const choices: (LookAroundEvery | 'custom')[] = supportsCustom
    ? [...LOOK_AROUND_EVERY_CHOICES, 'custom']
    : [...LOOK_AROUND_EVERY_CHOICES]
  return (
    <section className="space-y-1 wrap-anywhere">
      <SettingsSubsectionHeader
        className="flex-nowrap pb-2"
        title={t('settings.bots.lookAround.title', 'Look around')}
        description={lookAroundLine(
          { ...setting, timeZone: setting.timeZone ?? state?.timeZone },
          state?.lastLookedAt
        )}
        action={
          <Switch
            checked={setting.on}
            onCheckedChange={() => change({ on: !setting.on })}
            aria-label={t('settings.bots.lookAround.title', 'Look around')}
          />
        }
      />
      {setting.on ? null : (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.bots.lookAround.onDescription',
            'Read connected apps and projects to suggest next steps. No posts or file changes.',
            { name: bot.name }
          )}
        </p>
      )}
      {setting.on ? (
        <>
          <SettingsRow
            label={t('settings.bots.lookAround.every', 'How often')}
            description={t(
              'settings.bots.lookAround.everyDescription',
              'Each look uses your {{agent}} plan, like a short chat.',
              { agent: botAgentLabel(bot.agent) }
            )}
            control={
              <Select
                value={custom ? 'custom' : setting.every}
                onValueChange={(value) => {
                  if (!isChoice(value)) {
                    return
                  }
                  // The host turns custom hours off when a preset is picked, and fills them in from
                  // what it has saved, else the defaults, when Custom is.
                  changeSchedule(value === 'custom' ? { custom: { on: true } } : { every: value })
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-64 max-w-full"
                  aria-label={t('settings.bots.lookAround.every', 'How often')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {lookAroundChoiceLabel(choice, t, clock)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          {custom ? (
            <BotLookAroundCustomRows
              custom={custom}
              onChange={(next) => changeSchedule({ custom: next })}
            />
          ) : null}
          <SettingsSwitchRow
            label={t('settings.bots.lookAround.weekdaysOnly', 'Weekdays only')}
            checked={setting.weekdaysOnly}
            onChange={() => changeSchedule({ weekdaysOnly: !setting.weekdaysOnly })}
          />
          <BotLookAroundZoneRow
            setting={setting}
            hostTimeZone={state?.timeZone}
            canSet={supportsCustom}
            onUseDevice={() => change({ timeZone: deviceTimeZone() })}
          />
          <div className="space-y-2 py-3">
            <Label htmlFor={`bot-look-for-${bot.id}`}>
              {t('settings.bots.lookAround.focus', 'Look for')}
            </Label>
            <Input
              id={`bot-look-for-${bot.id}`}
              className="h-9"
              value={focus}
              maxLength={LOOK_AROUND_FOCUS_MAX_LENGTH}
              placeholder={t(
                'settings.bots.lookAround.focusPlaceholder',
                'PRs waiting on me, questions in #eng, issues due this week'
              )}
              onChange={(event) => setFocus(event.target.value)}
              onBlur={() => {
                if (typedFocus !== setting.focus) {
                  change({ focus: typedFocus })
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.currentTarget.blur()
                }
              }}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.bots.lookAround.focusDescription',
                'Optional. Leave empty to look for anything waiting on you.',
                { name: bot.name }
              )}
            </p>
          </div>
          <SettingsRow
            label={t('settings.bots.lookAround.lastLooked', 'Last looked')}
            description={
              <>
                {lastLookedText(state, upNext?.items.length ?? 0)}
                {state?.error ? (
                  <>
                    <br />
                    {botCodedText(state.error, state.failure, t)}
                  </>
                ) : null}
                <br />
                {t(
                  'settings.bots.lookAround.whileRunning',
                  'Orca must be running on this computer.',
                  { name: bot.name }
                )}
              </>
            }
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={state?.running === true || bot.paused}
                onClick={() => void lookNow(bot)}
              >
                {state?.running
                  ? t('settings.bots.lookAround.looking', 'Looking…')
                  : t('bots.upNext.lookNow', 'Look now')}
              </Button>
            }
          />
        </>
      ) : null}
    </section>
  )
}
