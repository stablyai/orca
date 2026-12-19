import { Puzzle } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  isLivePlugin,
  usePluginListDerived
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

function memoryPluginKeys(plugins: readonly PluginHostListEntry[]): string[] {
  return plugins
    .filter((plugin) => plugin.botMemoryProvider && isLivePlugin(plugin) && !plugin.needsReconsent)
    .map((plugin) => plugin.pluginKey)
}

export function BotMemoryPluginRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const keys = usePluginListDerived(memoryPluginKeys)
  const selected = bot.memoryPlugin
  const shared = Boolean(bot.shares?.length || bot.members.length)
  if (bot.hostId !== 'local' || isWebClientLocation() || (!selected && (shared || !keys.length))) {
    return null
  }
  const title = t('bots.settingsView.memoryPlugin', 'Memory plugin')
  const unavailable = selected && !keys.includes(selected)
  const warning = t(
    'bots.settingsView.memoryPluginDetail',
    'The plugin can store or forward text you type in private Home Chat on this computer. Messages with attachments are skipped.'
  )
  return (
    <SettingsInsetRow
      icon={<Puzzle />}
      title={title}
      detail={
        shared
          ? t(
              'bots.settingsView.memoryPluginShared',
              'Paused while this bot is shared or has other members.'
            )
          : unavailable
            ? [
                t(
                  'bots.settingsView.memoryPluginUnavailable',
                  'Paused until this plugin is available and approved.'
                ),
                warning
              ].join(' ')
            : warning
      }
      wrapDetail
      wrapEnd="select"
      end={
        <Select
          value={selected ?? 'off'}
          onValueChange={(key) => void update({ memoryPlugin: key === 'off' ? null : key })}
        >
          <SelectTrigger aria-label={title} size="xs" className="max-w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="off">{t('bots.settingsView.memoryPluginOff', 'Off')}</SelectItem>
            {unavailable ? (
              <SelectItem value={selected} disabled>
                {selected}
              </SelectItem>
            ) : null}
            {keys.map((key) => (
              <SelectItem key={key} value={key} disabled={shared}>
                {key}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
