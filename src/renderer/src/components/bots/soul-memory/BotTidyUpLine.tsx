// The quiet Home Chat line a tidy-up that changed something leaves; clicking opens the review.
import { useCardBot } from '@/lib/bot-catalog'
import { useState } from 'react'
import { Brain } from 'lucide-react'
import { BotTidyUpReview } from '@/components/bots/soul-memory/BotTidyUpReview'
import { useBotTidyUp } from '@/components/bots/soul-memory/use-bot-tidy-up'
import { useTranslate } from '@/i18n/use-translate'
import type { BotTidyUpNote } from '../../../../../shared/bots/soul-memory/bot-tidy-up'
import { NativeChatEventRow } from '@/components/native-chat/messages/events/NativeChatEventRow'

/** Read only once Review is open, so a transcript of old lines asks the host nothing. */
function Review({
  botId,
  onClose
}: {
  botId: string
  onClose: () => void
}): React.JSX.Element | null {
  const { view, undo } = useBotTidyUp(useCardBot(botId).ref)
  return view?.last ? (
    <BotTidyUpReview
      run={view.last}
      open
      onOpenChange={(open) => !open && onClose()}
      onUndo={() => view.last?.rowId && void undo(view.last.rowId)}
    />
  ) : null
}

export function BotTidyUpLine({ note }: { note: BotTidyUpNote }): React.JSX.Element {
  const t = useTranslate()
  const [reviewing, setReviewing] = useState(false)
  const changes = t('components.native-chat.tidyUp.changes', '{{count}} changes', {
    count: note.changes,
    defaultValue_one: '{{count}} change'
  })
  const text = `${t('components.native-chat.tidyUp.tidiedMemory', 'Tidied memory')} · ${changes}`
  const label =
    note.changes > 0
      ? t('components.native-chat.tidyUp.reviewChanges', 'Review {{count}} changes', {
          count: note.changes,
          defaultValue_one: 'Review {{count}} change'
        })
      : text
  return (
    <>
      <NativeChatEventRow
        icon={<Brain aria-hidden className="size-3.5" />}
        label={label}
        onOpen={note.changes > 0 ? () => setReviewing(true) : undefined}
      >
        {text}
      </NativeChatEventRow>
      {reviewing ? <Review botId={note.botId} onClose={() => setReviewing(false)} /> : null}
    </>
  )
}
