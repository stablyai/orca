import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { timeZoneChoices } from '../../../../../shared/automations/scheduling/time-zone-choices'
import { BOTS_TIMEZONE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectGroup
} from '../form-controls/SettingsSearchableSelect'

const COMPUTER_CLOCK = 'none'

function zoneGroups(current: string | undefined): SettingsSearchableSelectGroup[] {
  const regions = Map.groupBy(timeZoneChoices(current), ({ region = '' }) => region)
  return [...regions].map(([region, choices]) => ({
    key: `region:${region}`,
    heading: region || undefined,
    options: choices.map(({ zone, city }) => ({ value: zone, label: city, keywords: [zone] }))
  }))
}

/** The bot's one time zone, on the page of each schedule that follows it. */
export function BotTimeZoneRow({
  bot,
  description,
  update
}: {
  bot: Bot
  description?: string
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const supported = useBotHostHas(bot.hostId, BOTS_TIMEZONE_RUNTIME_CAPABILITY)
  const label = t('settings.bots.timeZone.title', 'Time zone')
  return (
    <SettingsRow
      label={label}
      description={description}
      control={
        <SettingsSearchableSelect
          ariaLabel={label}
          fitValue
          value={bot.timezone ?? COMPUTER_CLOCK}
          groups={[
            {
              key: COMPUTER_CLOCK,
              options: [
                {
                  value: COMPUTER_CLOCK,
                  label: t('settings.bots.timeZone.computerClock', 'Computer’s clock')
                }
              ]
            },
            ...zoneGroups(bot.timezone)
          ]}
          disabled={!supported}
          searchPlaceholder={t('settings.bots.timeZone.search', 'Search time zones…')}
          onValueChange={(value) =>
            void update({ timezone: value === COMPUTER_CLOCK ? null : value })
          }
        />
      }
    />
  )
}
