import { Eye, Moon, RotateCcw } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  botLookAround,
  lookAroundSupported
} from '../../../../../shared/bots/look-around/bot-look-around'
import { botTidyUp } from '../../../../../shared/bots/soul-memory/bot-tidy-up'
import { lookAroundValue, tidyUpValue } from './bot-settings-row-states'
import type { BotSettingsPage } from '@/lib/bots/settings/bot-settings-place'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'
type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>
function BotSettingsSwitch(props: React.ComponentProps<typeof Switch>): React.JSX.Element {
  return <Switch {...props} size="compact" className="after:absolute after:-inset-2" />
}
export function ScheduleGroup({
  bot,
  update,
  open
}: {
  bot: Bot
  update: Update
  open: (page: BotSettingsPage) => void
}): React.JSX.Element {
  const t = useTranslate()
  const lookAround = botLookAround(bot)
  const tidyUp = botTidyUp(bot)
  const lookAroundTitle = t('settings.bots.lookAround.title', 'Look around')
  const tidyUpTitle = t('settings.bots.tidyUp.title', 'Memory upkeep')
  return (
    <SettingsInsetGroup title={t('bots.settingsView.schedule', 'Schedule')}>
      {lookAroundSupported(bot.agent) ? (
        <SettingsInsetRow
          icon={<Eye />}
          title={lookAroundTitle}
          value={lookAroundValue(lookAround)}
          page="look-around"
          onOpen={() => open('look-around')}
          end={
            <BotSettingsSwitch
              checked={lookAround.on}
              aria-label={lookAroundTitle}
              onCheckedChange={() => void update({ lookAround: { on: !lookAround.on } })}
            />
          }
        />
      ) : null}
      <SettingsInsetRow
        icon={<Moon />}
        title={tidyUpTitle}
        value={tidyUpValue(tidyUp)}
        page="tidy-up"
        onOpen={() => open('tidy-up')}
        end={
          <BotSettingsSwitch
            checked={tidyUp.on}
            aria-label={tidyUpTitle}
            onCheckedChange={() => void update({ tidyUp: { on: !tidyUp.on } })}
          />
        }
      />
      {!bot.shareViewer ? (
        <SettingsInsetRow
          icon={<RotateCcw />}
          title={t('bots.homeRotation.title', 'Home rotation')}
          value={
            bot.homeRotation?.setting.on
              ? t('bots.homeRotation.on', 'On')
              : t('bots.homeRotation.off', 'Off')
          }
          page="home-rotation"
          onOpen={() => open('home-rotation')}
        />
      ) : null}
    </SettingsInsetGroup>
  )
}
