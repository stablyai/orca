import { FolderTree, Hourglass } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_ITEMS_STALE_CHOICES as CHOICES,
  type Bot,
  type BotItemsStale
} from '../../../../../shared/bot-types'
import { BOT_ITEM_DEFAULT_STALE_DAYS } from '../../../../../shared/bots/bot-items'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { BotSettingsSwitch, SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

export function BotItemsSettingsGroup({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const routing = t('bots.settingsView.taskWorkspaceRouting', 'Route workers by task workspace')
  return (
    <SettingsInsetGroup title={t('bots.settingsView.items', 'Items')}>
      <BotItemsStaleRow bot={bot} update={update} />
      <SettingsInsetRow
        icon={<FolderTree />}
        title={routing}
        end={
          <BotSettingsSwitch
            checked={bot.routeWorkersByTaskWorkspace === true}
            aria-label={routing}
            onCheckedChange={(enabled) => void update({ routeWorkersByTaskWorkspace: enabled })}
          />
        }
      />
    </SettingsInsetGroup>
  )
}

function BotItemsStaleRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const value = bot.itemsStale ?? BOT_ITEM_DEFAULT_STALE_DAYS
  const title = t('bots.settingsView.itemsStale.shortTitle', 'Stale after')
  const choiceLabel = t('bots.settingsView.itemsStale.title', 'Mark items stale after')
  const label = (choice: BotItemsStale): string =>
    choice === 'never'
      ? t('bots.settingsView.itemsStale.never', 'Never')
      : t('bots.settingsView.itemsStale.days', '{{days}} days', { days: choice })
  return (
    <SettingsInsetRow
      icon={<Hourglass />}
      title={title}
      end={
        <Select
          value={String(value)}
          onValueChange={(next) => {
            const choice = CHOICES.find((entry) => String(entry) === next)
            if (choice !== undefined) {
              void update({ itemsStale: choice })
            }
          }}
        >
          <SelectTrigger size="xs" aria-label={choiceLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHOICES.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {label(choice)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
