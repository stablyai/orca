// Bot settings: item staleness, system wake-up digest throttling, and fresh-context routine check-backs.
import { Clock, Hourglass, MessageSquarePlus } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_ITEMS_STALE_CHOICES as CHOICES,
  BOT_SYSTEM_WAKE_THROTTLE_CHOICES as THROTTLE_CHOICES,
  type Bot,
  type BotItemsStale,
  type BotSystemWakeThrottle
} from '#shared/bot-types'
import { BOT_ITEM_DEFAULT_STALE_DAYS } from '#shared/bots/items/bot-items'
import {
  BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_HOURS,
  botSystemWakeContext
} from '#shared/bots/settings/bot-system-wake-policy'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

export function BotItemsSettingsGroup({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const value = bot.itemsStale ?? BOT_ITEM_DEFAULT_STALE_DAYS
  const choiceLabel = t('bots.settingsView.itemsStale.title', 'Mark items stale after')
  const label = (choice: BotItemsStale): string =>
    choice === 'never'
      ? t('bots.settingsView.itemsStale.never', 'Never')
      : t('bots.settingsView.itemsStale.days', '{{days}} days', { days: choice })

  const throttleValue = bot.systemWakeThrottle ?? BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_HOURS
  const throttleTitle = t('bots.settingsView.systemWakeThrottle.title', 'Batch item nudges every')
  const throttleDetail =
    throttleValue === 'never'
      ? t(
          'bots.settingsView.systemWakeThrottle.detailNever',
          'Stale In progress nudges and unanswered-question reminders are off. Waiting check-backs still batch every 4 hours.'
        )
      : t(
          'bots.settingsView.systemWakeThrottle.detail',
          'Groups stale In progress nudges, unanswered-question reminders, and Waiting check-backs. Never turns off stale nudges and question reminders.'
        )
  const throttleLabel = (choice: BotSystemWakeThrottle): string =>
    choice === 'never'
      ? t('bots.settingsView.systemWakeThrottle.never', 'Never')
      : choice === 1
        ? t('bots.settingsView.systemWakeThrottle.oneHour', '1 hour')
        : t('bots.settingsView.systemWakeThrottle.hours', '{{hours}} hours', { hours: choice })

  const freshContext = botSystemWakeContext(bot.systemWakeContext) === 'new'
  const freshContextTitle = t(
    'bots.settingsView.systemWakeContext.title',
    'Run routine check-backs in a new chat'
  )

  return (
    <>
      <SettingsInsetRow
        icon={<Hourglass />}
        title={choiceLabel}
        wrapEnd="select"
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
      <SettingsInsetRow
        icon={<Clock />}
        title={throttleTitle}
        detail={throttleDetail}
        wrapDetail
        wrapEnd="select"
        end={
          <Select
            value={String(throttleValue)}
            onValueChange={(next) => {
              const choice = THROTTLE_CHOICES.find((entry) => String(entry) === next)
              if (choice !== undefined) {
                void update({ systemWakeThrottle: choice })
              }
            }}
          >
            <SelectTrigger size="xs" aria-label={throttleTitle}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {THROTTLE_CHOICES.map((choice) => (
                <SelectItem key={choice} value={String(choice)}>
                  {throttleLabel(choice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <SettingsInsetRow
        icon={<MessageSquarePlus />}
        title={freshContextTitle}
        detail={t(
          'bots.settingsView.systemWakeContext.description',
          'Keeps routine 3-day item check-backs out of long Home Chats.'
        )}
        wrapDetail
        end={
          <Switch
            size="compact"
            className="after:absolute after:-inset-2"
            checked={freshContext}
            aria-label={freshContextTitle}
            onCheckedChange={(checked) =>
              void update({ systemWakeContext: checked ? 'new' : 'home' })
            }
          />
        }
      />
    </>
  )
}
