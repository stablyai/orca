import { Activity, BatteryLow } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetRow, BotSettingsSwitch } from './BotSettingsRows'
import { BOTS_QUOTA_PAUSE_TOGGLE_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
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
  const quotaLabel = t('bots.quotaPauseLabel', 'Pause below 1% remaining quota')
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
          title={quotaLabel}
          end={
            <BotSettingsSwitch
              checked={bot.quotaPauseEnabled !== false}
              aria-label={quotaLabel}
              onCheckedChange={(quotaPauseEnabled) => void update({ quotaPauseEnabled })}
            />
          }
        />
      )}
    </>
  )
}
