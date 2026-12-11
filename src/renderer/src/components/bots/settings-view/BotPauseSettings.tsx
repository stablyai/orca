import { useId, useState } from 'react'
import { Activity, BatteryLow } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import {
  BotQuotaPausePercentSchema,
  DEFAULT_BOT_QUOTA_PAUSE_PERCENT,
  type Bot
} from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetRow, BotSettingsSwitch } from './BotSettingsRows'
import {
  BOTS_QUOTA_PAUSE_PERCENT_CAPABILITY,
  BOTS_QUOTA_PAUSE_TOGGLE_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'

export function BotPauseSettings({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}) {
  const t = useTranslate()
  const supportsQuota = useBotHostHas(bot.hostId, BOTS_QUOTA_PAUSE_TOGGLE_CAPABILITY)
  const supportsPercent = useBotHostHas(bot.hostId, BOTS_QUOTA_PAUSE_PERCENT_CAPABILITY)
  const percent = bot.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
  const [draft, setDraft] = useState<string | null>(null)
  const invalid = draft !== null && !BotQuotaPausePercentSchema.safeParse(Number(draft)).success
  const errorId = useId()
  const quotaLabel = supportsPercent
    ? t('bots.quotaPause.title', 'Pause on low quota')
    : t('bots.quotaPauseLabel', 'Pause below 1% remaining quota')
  return (
    <>
      <SettingsInsetRow
        icon={<Activity />}
        title={t('settings.bots.active', 'Active')}
        end={
          <BotSettingsSwitch
            checked={!bot.paused}
            aria-label={t('settings.bots.active', 'Active')}
            onCheckedChange={() => void update({ paused: !bot.paused })}
          />
        }
      />
      {supportsQuota && (bot.agent === 'claude' || bot.agent === 'codex') && (
        <SettingsInsetRow
          icon={<BatteryLow />}
          title={<span className="whitespace-normal">{quotaLabel}</span>}
          detail={
            supportsPercent &&
            invalid && (
              <span id={errorId}>
                {t('bots.quotaPause.invalid', 'Enter a whole number from 1 to 100.')}
              </span>
            )
          }
          wrapDetail
          wrapEnd={supportsPercent ? 'button' : undefined}
          end={
            <>
              {supportsPercent && (
                <label className="inline-flex items-center gap-1 pr-1.5 text-xs text-muted-foreground">
                  <Input
                    aria-label={t('bots.quotaPause.percent', 'Remaining quota threshold (%)')}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? errorId : undefined}
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    density="compact"
                    className="w-16"
                    value={draft ?? percent}
                    onChange={(event) => setDraft(event.currentTarget.value)}
                    onBlur={() => {
                      if (draft !== null && !invalid && Number(draft) !== percent) {
                        void update({ quotaPausePercent: Number(draft) })
                      }
                      setDraft(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !invalid) {
                        event.currentTarget.blur()
                      }
                    }}
                  />
                  %
                </label>
              )}
              <BotSettingsSwitch
                checked={bot.quotaPauseEnabled !== false}
                aria-label={quotaLabel}
                onCheckedChange={(quotaPauseEnabled) => void update({ quotaPauseEnabled })}
              />
            </>
          }
        />
      )}
    </>
  )
}
