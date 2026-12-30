// Bot settings: whether closed-tab side chats stay listed under the bot in the left Bots sidebar.
import { PanelLeft } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot } from '#shared/bot-types'
import { BOTS_KEEP_SIDE_CHATS_IN_SIDEBAR_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

export function BotKeepSideChatsSettingsRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostSupports = useBotHostHas(bot.hostId, BOTS_KEEP_SIDE_CHATS_IN_SIDEBAR_RUNTIME_CAPABILITY)
  if (!hostSupports || bot.shareViewer) {
    return null
  }
  const title = t(
    'bots.settingsView.keepSideChatsInSidebar.title',
    'Keep side chats in the sidebar'
  )
  return (
    <SettingsInsetRow
      icon={<PanelLeft />}
      title={title}
      detail={t(
        'bots.settingsView.keepSideChatsInSidebar.description',
        'Keep closed-tab side chats listed under this bot until you hide them.'
      )}
      wrapDetail
      end={
        <Switch
          size="compact"
          className="after:absolute after:-inset-2"
          checked={bot.keepSideChatsInSidebar === true}
          aria-label={title}
          onCheckedChange={(checked) => void update({ keepSideChatsInSidebar: checked })}
        />
      }
    />
  )
}
