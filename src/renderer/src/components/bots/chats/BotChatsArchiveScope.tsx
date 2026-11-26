// The Chats tab's Active / Archived switch; archiving only hides a chat on this desktop.
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import type { BotChatsScope } from './use-bot-chat-archive'

export function BotChatsArchiveScope({
  value,
  onChange,
  onReset
}: {
  value: BotChatsScope
  onChange: (value: BotChatsScope) => void
  /** Paging starts over in the other list. */
  onReset: (steps: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex pt-2">
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        size="xs"
        density="compact"
        value={value}
        aria-label={t('bots.chats.title', 'Chats')}
        onValueChange={(next) => {
          if (next === 'active' || next === 'archived') {
            onChange(next)
            onReset(0)
          }
        }}
      >
        <ToggleGroupItem value="active">{t('bots.chats.active', 'Active')}</ToggleGroupItem>
        <ToggleGroupItem value="archived">{t('bots.chats.archived', 'Archived')}</ToggleGroupItem>
      </ToggleGroup>
    </div>
  )
}
