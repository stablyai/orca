// One row's share of an item card: the header naming the items (it opens them in the right sidebar)
// and the row's own content.
import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import type { BotChatIdentity } from '@/components/bots/chats/use-bot-chat-identity'
import type { NativeChatItemCardEdges } from '../conversation/slots/native-chat-bot-item-cards'
import { NativeChatBotFace } from './NativeChatBotFace'
import { NativeChatBotItemCardHeader } from './NativeChatBotItemCardHeader'
import { NativeChatCardItemContext } from './native-chat-card-item-context'
import { NativeChatBotReplySourceHeader } from './NativeChatBotReplySourceHeader'

export function NativeChatBotItemCard({
  card: { items, sources, opens, closes },
  bot,
  markerAbove,
  statusAbove,
  continuesTurn,
  endsOnActions,
  children
}: {
  card: NativeChatItemCardEdges
  /** Its face stands beside the card that opens. */
  bot: BotChatIdentity | null | undefined
  /** The "New" line and the turn's bar, above the card that opens or inside the one that carries on. */
  markerAbove: ReactNode
  statusAbove: ReactNode
  /** The turn's next row follows close under this one. */
  continuesTurn: boolean
  /** Its content ends on the reply's hover actions, whose own space already pads the card. */
  endsOnActions: boolean
  children: ReactNode
}): React.JSX.Element {
  const lead =
    markerAbove || statusAbove ? (
      <>
        {markerAbove}
        {statusAbove}
      </>
    ) : null
  return (
    <div className="flex flex-col gap-3">
      {opens ? lead : null}
      <div
        data-bot-item-card=""
        className={cn(
          'relative border-x border-chat-code-border',
          opens && 'rounded-t-lg border-t',
          // An open end reaches across the row gap to the card's next row.
          closes ? 'rounded-b-lg border-b' : '-mb-4'
        )}
      >
        {opens && bot ? <NativeChatBotFace bot={bot} /> : null}
        {opens && items.length > 0 ? <NativeChatBotItemCardHeader items={items} /> : null}
        {opens && sources ? <NativeChatBotReplySourceHeader sources={sources} /> : null}
        <div
          className={cn(
            'flex flex-col gap-3 px-3.5',
            opens && 'pt-3',
            closes ? (endsOnActions ? 'pb-1' : 'pb-3') : continuesTurn ? 'pb-2' : 'pb-4'
          )}
        >
          {!opens && lead ? (
            <div className="-mx-3.5 border-t border-chat-code-border px-3.5 pt-2.5">{lead}</div>
          ) : null}
          <NativeChatCardItemContext value={items.length === 1 ? items[0]!.uid : null}>
            {children}
          </NativeChatCardItemContext>
        </div>
      </div>
    </div>
  )
}
