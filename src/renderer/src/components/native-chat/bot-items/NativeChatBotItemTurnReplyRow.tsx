import type { BotItemTurnReplyNote } from '../../../../../shared/bots/bot-item-turn-note'
import { cn } from '@/lib/class-names'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { ItemChip } from './NativeChatBotItemNoteRow'

export function NativeChatBotItemTurnReplyRow({
  note
}: {
  note: BotItemTurnReplyNote
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'space-y-2 rounded-md border border-border bg-muted/20 p-3 text-sm text-chat-foreground',
        note.outcome === 'failed' && 'border-destructive/40'
      )}
    >
      <div className="flex items-center gap-2">
        <ItemChip
          item={{
            uid: note.itemUid,
            number: note.itemNumber,
            title: note.itemTitle,
            status: note.outcome === 'failed' ? 'needs_you' : 'working'
          }}
        />
      </div>
      {note.reply ? <NativeChatMarkdown content={note.reply} /> : null}
    </div>
  )
}
