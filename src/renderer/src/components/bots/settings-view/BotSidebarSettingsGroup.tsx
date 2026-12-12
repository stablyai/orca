// Bot settings: local sidebar preferences for this bot.
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { botShowAllWorkersKey } from '../../../../../shared/bots/bot-chat-tree'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

export function BotSidebarSettingsGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const showAllWorkers = useAppStore(
    (s) => s.botShowAllWorkers[botShowAllWorkersKey(bot.hostId, bot.id)] === true
  )
  const setBotShowAllWorkers = useAppStore((s) => s.setBotShowAllWorkers)
  const label = t('settings.bots.showAllWorkers', 'Show all workers by default')
  return (
    <SettingsInsetGroup title={t('settings.bots.sidebar', 'Sidebar')}>
      <SettingsInsetRow
        title={label}
        detail={t(
          'settings.bots.showAllWorkersDescription',
          'Show every worker in the sidebar without paging after restarting Orca.'
        )}
        wrapDetail
        end={
          <Switch
            checked={showAllWorkers}
            size="compact"
            className="after:absolute after:-inset-2"
            aria-label={label}
            onCheckedChange={(checked) => setBotShowAllWorkers(bot.hostId, bot.id, checked)}
          />
        }
      />
    </SettingsInsetGroup>
  )
}
