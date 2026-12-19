// Bot settings: where its automations' runs go while the worker fleet is on.
import { Server } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { runsOnChoiceOf } from '../../../../../shared/automations/automation-runs-on'
import { useRunsOnChoices } from '../../automations/authoring/use-runs-on-choices'
import {
  runsOnChoiceLabel,
  runsOnMissingHint
} from '../../automations/authoring/AutomationRunsOnField'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

const HERE = 'here'

export function BotRunsOnSettingsGroup({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const choices = useRunsOnChoices()
  if (!choices) {
    return null
  }
  const current = runsOnChoiceOf(choices, bot.runsOn)
  const listed = choices.some((choice) => choice.on === current.on)
    ? choices
    : [...choices, current]
  const title = t('bots.settingsView.runsOn.title', 'Runs on')
  return (
    <SettingsInsetGroup title={t('bots.settingsView.runsOn.group', 'Fleet')}>
      <SettingsInsetRow
        icon={<Server />}
        title={title}
        wrapDetail
        detail={
          current.missing
            ? runsOnMissingHint(current, t)
            : t(
                'bots.settingsView.runsOn.description',
                'Where its automations’ runs in a new conversation go. An automation’s own choice wins; chats stay on this computer.'
              )
        }
        end={
          <Select
            value={current.on ?? HERE}
            onValueChange={(on) =>
              void update({
                runsOn:
                  on === HERE
                    ? null
                    : { on, ...(bot.runsOn?.retries ? { retries: bot.runsOn.retries } : {}) }
              })
            }
          >
            <SelectTrigger size="xs" aria-label={title}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {listed.map((choice) => (
                <SelectItem key={choice.on ?? HERE} value={choice.on ?? HERE}>
                  {runsOnChoiceLabel(choice, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsInsetGroup>
  )
}
