// How long a finished bot chat sits idle before it archives itself, for every bot on this desktop.
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_CHAT_AUTO_ARCHIVE_CHOICES,
  isBotChatAutoArchive,
  type BotChatAutoArchive
} from '#shared/bots/chat-tree/bot-chat-archive'
import {
  setBotChatAutoArchiveSetting,
  useBotChatAutoArchiveSetting
} from '@/components/bots/chats/use-bot-chat-archive'
import { SettingsRow } from '../form-controls/SettingsFormControls'

export function BotChatAutoArchiveRow(): React.JSX.Element {
  const t = useTranslate()
  const value = useBotChatAutoArchiveSetting()
  const label = t('settings.bots.autoArchive', 'Archive idle chats')
  const choiceLabel = (choice: BotChatAutoArchive): string => {
    switch (choice) {
      case 'off':
        return t('settings.bots.autoArchiveOff', 'Off')
      case '30m':
        return t('settings.bots.autoArchive30m', 'After 30 minutes')
      case '2h':
        return t('settings.bots.autoArchive2h', 'After 2 hours')
      case '24h':
        return t('settings.bots.autoArchive24h', 'After 24 hours')
      case '7d':
        return t('settings.bots.autoArchive7d', 'After 7 days')
    }
  }
  return (
    <SettingsRow
      label={label}
      description={t(
        'settings.bots.autoArchiveDescription',
        'Move finished chats to Archived after no activity for this long. Home Chat and the chat on screen stay. New activity brings a chat back.'
      )}
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            if (isBotChatAutoArchive(next)) {
              setBotChatAutoArchiveSetting(next)
            }
          }}
        >
          <SelectTrigger size="sm" className="min-w-[160px] max-w-full" aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            {BOT_CHAT_AUTO_ARCHIVE_CHOICES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {choiceLabel(choice)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
