import { createContext, useContext, useId } from 'react'
import { MessagesSquare } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { BotGroupTurn } from '../../../../shared/bots/bot-group'
import { botGroupExchangeNames } from '../../../../shared/bots/bot-group-peer-exchange'
import type { BotGroupRoomRow } from '../../../../shared/bots/bot-group-room-order'
import {
  NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../native-chat/messages/events/native-chat-timeline-row'
import { useNativeChatDisclosure } from '../native-chat/messages/disclosure/native-chat-disclosure-store'
import { NativeChatTranscriptScrollContext } from '../native-chat/viewport/scroll/native-chat-transcript-scroll-context'

/** How the room draws one of its rows, and whether Find needs every row drawn. */
export const BotGroupExchangeRowsContext = createContext<{
  renderRow: (row: BotGroupRoomRow) => React.ReactNode
  findActive: boolean
}>({ renderRow: () => null, findActive: false })

/** What members told each other for this turn's answer: one quiet row over it that opens to the
 *  same lines and replies the room showed while they worked. */
export function BotGroupPeerExchange({
  exchange,
  turn
}: {
  exchange: readonly BotGroupRoomRow[]
  turn: Pick<BotGroupTurn, 'botId' | 'operationId'>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const detailsId = useId()
  const { renderRow, findActive } = useContext(BotGroupExchangeRowsContext)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const { open: disclosed, setOpen } = useNativeChatDisclosure(
    `bot-group-exchange:${turn.operationId}`,
    false
  )
  const open = disclosed || findActive
  const label = t('bots.groups.exchangeWith', 'Discussion with {{names}}', {
    names: new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
      botGroupExchangeNames(exchange, turn.botId)
    )
  })
  return (
    <div data-group-exchange={turn.operationId}>
      <button
        type="button"
        data-native-chat-find-skip=""
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        title={label}
        className={`${NATIVE_CHAT_TIMELINE_ROW_CLASS} ${NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS} text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
        onClick={() => {
          // Opening by hand stops following the end, so the row stays put and opens downward.
          if (!open) {
            transcriptScroll?.readerLeavesEnd()
          }
          setOpen(!open)
        }}
      >
        <span aria-hidden className={NATIVE_CHAT_TIMELINE_ICON_SLOT_CLASS}>
          <MessagesSquare className="size-3.5" />
        </span>
        <span className="min-w-0 truncate">{label}</span>
        <NativeChatTimelineRightSlot kind="chevron" open={open} revealOnHover={false} />
      </button>
      {open ? (
        <div id={detailsId} className="mt-2 space-y-5 border-l border-border pb-1 pl-4">
          {exchange.map((row) => (
            <div key={row.id} className="space-y-5 empty:hidden">
              {renderRow(row)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
