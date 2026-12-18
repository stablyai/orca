import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { NotesSendBotItemTarget } from './review-notes-bot-item-target'

export function ReviewNotesBotItemTargetMenuItem({
  target,
  disabled,
  onSend
}: {
  target: NotesSendBotItemTarget
  disabled: boolean
  onSend: (target: NotesSendBotItemTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name =
    target.title?.trim() ||
    t('auto.components.editor.ReviewNotesSendMenuContent.botItemTarget', 'This bot item')
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() => onSend(target)}
      title={name}
      className="min-w-[240px] gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium"
    >
      <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
        <span className="truncate">{name}</span>
        <span className="truncate text-[11px] font-normal text-muted-foreground">
          {t(
            'auto.components.editor.ReviewNotesSendMenuContent.botItemTargetHint',
            'Bot item · wakes the bot'
          )}
        </span>
      </span>
    </DropdownMenuItem>
  )
}
