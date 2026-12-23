// @protected-copy scope=file
import { Trash2 } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

export function BotChatDeletionRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('settings.bots.allowChatDeletion', 'Allow chat deletion')
  return (
    <SettingsInsetRow
      icon={<Trash2 />}
      title={title}
      detail={t(
        'settings.bots.allowChatDeletionDetail',
        'Let this bot permanently delete its own inactive side chats without asking you.'
      )}
      wrapDetail
      end={
        <Switch
          checked={bot.allowChatDeletion === true}
          aria-label={title}
          onCheckedChange={(checked) => void update({ allowChatDeletion: checked })}
          size="compact"
          className="after:absolute after:-inset-2"
        />
      }
    />
  )
}
