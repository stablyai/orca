// Bot settings: whether Orca posts its progress message in the bot's Slack conversations.
import { MessageSquare } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import {
  BOT_SLACK_PROGRESS_CHOICES as CHOICES,
  type BotSlackProgress
} from '../../../../../shared/bots/bot-slack-progress'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

export function BotSlackSettingsGroup({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  if (botSlackApps(bot).length === 0) {
    return null
  }
  const title = t('bots.settingsView.slackProgress.title', 'Progress message')
  const label = (choice: BotSlackProgress): string =>
    choice === 'on'
      ? t('bots.settingsView.slackProgress.on', 'On')
      : choice === 'off-in-dms'
        ? t('bots.settingsView.slackProgress.offInDms', 'Off in DMs')
        : t('bots.settingsView.slackProgress.off', 'Off')
  return (
    <SettingsInsetGroup title={t('bots.settingsView.slack', 'Slack')}>
      <SettingsInsetRow
        icon={<MessageSquare />}
        title={title}
        detail={t(
          'bots.settingsView.slackProgress.detail',
          'Shows “Working on…” while the bot works. Reactions and replies still post.'
        )}
        wrapDetail
        end={
          <Select
            value={bot.slackProgress ?? 'on'}
            onValueChange={(next) => {
              const choice = CHOICES.find((entry) => entry === next)
              if (choice !== undefined) {
                void update({ slackProgress: choice })
              }
            }}
          >
            <SelectTrigger size="xs" aria-label={title}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CHOICES.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {label(choice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsInsetGroup>
  )
}
