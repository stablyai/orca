// While a card is longer than what is above the fold, its header stays at the transcript's top until
// the card has scrolled by, then leaves with the card's end. The card's own header can't be sticky, as
// a card spans many rows, so this one sticks within a track laid over the card: scrolling never waits
// on script to move it.
import { useLayoutEffect, useRef, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { BotChatIdentity } from '@/components/bots/chats/use-bot-chat-identity'
import { NativeChatBotFace } from '../../bot-items/NativeChatBotFace'
import { NativeChatBotItemCardHeader } from '../../bot-items/NativeChatBotItemCardHeader'
import { NativeChatBotReplySourceHeader } from '../../bot-items/NativeChatBotReplySourceHeader'
import {
  sameNativeChatBotItems,
  type NativeChatItemCardEdges
} from '../../conversation/slots/native-chat-bot-item-cards'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'
import { nativeChatTranscriptTopClearance } from './native-chat-transcript-top'

export function NativeChatHeldItemHeader({
  bot,
  scrollRef,
  slots,
  virtualItems
}: {
  bot: BotChatIdentity | null | undefined
  scrollRef: React.RefObject<HTMLDivElement | null>
  slots: readonly NativeChatTranscriptSlot[]
  virtualItems: NativeChatTranscriptWindow['virtualItems']
}): React.JSX.Element {
  const [held, setHeld] = useState<NativeChatItemCardEdges | null>(null)
  const holder = useRef<HTMLDivElement>(null)

  const place = useLatestHandler(() => {
    const scroller = scrollRef.current
    const box = holder.current
    if (!scroller || !box) {
      return
    }
    const clearance = nativeChatTranscriptTopClearance(scroller)
    const top = scroller.getBoundingClientRect().top + clearance
    const cards = [...scroller.querySelectorAll<HTMLElement>('[data-bot-item-card]')]
    const edges = (card: HTMLElement | undefined): NativeChatItemCardEdges | undefined => {
      const slot =
        slots[Number(card?.closest<HTMLElement>('[data-native-chat-row-key]')?.dataset.index)]
      return slot?.kind === 'message' ? slot.itemCard : undefined
    }
    let from = cards.findLastIndex((card) => card.getBoundingClientRect().top < top)
    let to = from
    while (from > 0 && edges(cards[from - 1])?.closes === false) {
      from -= 1
    }
    while (cards[to + 1] && edges(cards[to])?.closes === false) {
      to += 1
    }
    const covering = edges(cards[from])
    const row = box.getBoundingClientRect()
    const start = cards[from]?.getBoundingClientRect()
    const end = cards[to]?.getBoundingClientRect().bottom
    if (
      !(covering?.items.length || covering?.sources) ||
      !start ||
      end === undefined ||
      end <= top - clearance
    ) {
      setHeld(null)
      return
    }
    box.style.setProperty('--held-clearance', `${clearance}px`)
    box.style.setProperty('--held-left', `${start.left - row.left}px`)
    box.style.setProperty('--held-width', `${start.width}px`)
    box.style.setProperty('--held-top', `${start.top - row.top}px`)
    box.style.setProperty('--held-height', `${end - start.top}px`)
    setHeld((previous) =>
      previous &&
      previous.sources === covering.sources &&
      sameNativeChatBotItems(previous.items, covering.items)
        ? previous
        : covering
    )
  })

  useLayoutEffect(() => {
    const element = scrollRef.current
    element?.addEventListener('scroll', place, { passive: true })
    return () => element?.removeEventListener('scroll', place)
  }, [place, scrollRef])
  useLayoutEffect(place, [place, slots, virtualItems, held])

  return (
    <div ref={holder} data-native-chat-held-item="" className="relative z-10 h-0">
      {held ? (
        <div data-native-chat-held-item-track="" className="pointer-events-none absolute">
          <div data-native-chat-held-item-band="" aria-hidden className="sticky bg-chat-pane" />
          <div data-native-chat-held-item-header="" className="sticky">
            {bot ? <NativeChatBotFace bot={bot} /> : null}
            <div className="bg-chat-pane">
              <div className="pointer-events-auto rounded-t-lg border-x border-t border-chat-code-border">
                {held.items.length > 0 ? (
                  <NativeChatBotItemCardHeader items={held.items} />
                ) : held.sources ? (
                  <NativeChatBotReplySourceHeader sources={held.sources} />
                ) : null}
              </div>
            </div>
            {/* Text dissolves under the header rather than being cut mid-line by its edge. */}
            <div
              aria-hidden
              className="mx-px h-4 bg-linear-to-b from-chat-pane from-25% to-transparent"
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
