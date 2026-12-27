// Floats over the chat's end while a question waiting on you is off screen. One leads straight to it;
// several open upward into a list.
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp } from 'lucide-react'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatTranscriptSlot } from '../conversation/slots/native-chat-transcript-slots'
import { nativeChatTranscriptSlotRow } from '../viewport/navigation/use-native-chat-rail-jump-landing'
import {
  keepFocusOnPress,
  NATIVE_CHAT_FLOATING_BUTTON_CLASS
} from '../viewport/scroll/native-chat-floating-button'
import type { NativeChatTranscriptWindow } from '../viewport/virtualization/native-chat-transcript-window-types'
import {
  useNativeChatWaitingAsks,
  type NativeChatAskPlace,
  type NativeChatWaitingAsk
} from './use-native-chat-waiting-asks'

type Side = 'above' | 'below'
type Range = NativeChatTranscriptWindow['visibleRange']
type ScrollRef = React.RefObject<HTMLDivElement | null>

const placeKey = (place: NativeChatAskPlace): string => `${place.slotIndex}:${place.askIndex}`

/** Which way each ask is from what is on screen; null while on screen. */
function useAskSides(
  asks: readonly NativeChatWaitingAsk[],
  range: Range,
  scrollRef: ScrollRef,
  newer: boolean
): (Side | null)[] {
  const [edges, setEdges] = useState<Record<string, Side | null>>({})
  const start = range?.startIndex
  const end = range?.endIndex
  // Only a slot at either edge can have some of its questions outside the viewport.
  const atEdge = asks
    .flatMap(({ place }) =>
      place && (place.slotIndex === start || place.slotIndex === end) ? [placeKey(place)] : []
    )
    .join()
  useEffect(() => {
    const root = scrollRef.current
    if (!root || !atEdge) {
      return
    }
    const keys = new Map<Element, string>()
    const observer = new IntersectionObserver(
      (entries) =>
        setEdges((previous) => {
          const next = { ...previous }
          for (const { target, isIntersecting, boundingClientRect, rootBounds } of entries) {
            const above = boundingClientRect.top < (rootBounds?.top ?? 0)
            next[keys.get(target)!] = isIntersecting ? null : above ? 'above' : 'below'
          }
          return next
        }),
      { root }
    )
    for (const key of atEdge.split(',')) {
      const [slotIndex, askIndex] = key.split(':').map(Number)
      const row = nativeChatTranscriptSlotRow(root, slotIndex!)?.querySelectorAll(
        '[data-bot-needs-you]'
      )[askIndex!]
      if (row) {
        keys.set(row, key)
        observer.observe(row)
      }
    }
    return () => {
      observer.disconnect()
      setEdges({})
    }
  }, [atEdge, scrollRef])
  return asks.map(({ place }) => {
    if (!place) {
      return newer ? 'below' : 'above'
    }
    if (start === undefined || end === undefined) {
      return null
    }
    if (place.slotIndex === start || place.slotIndex === end) {
      return edges[placeKey(place)] ?? null
    }
    return place.slotIndex < start ? 'above' : place.slotIndex > end ? 'below' : null
  })
}

export function NativeChatNeedsYouIsland({
  slots,
  range,
  scrollRef,
  olderUnloaded,
  newerUnloaded,
  onJump
}: {
  slots: readonly NativeChatTranscriptSlot[]
  range: Range
  scrollRef: ScrollRef
  olderUnloaded: boolean
  newerUnloaded: boolean
  onJump: (place: NativeChatAskPlace) => void
}): React.JSX.Element | null {
  const asks = useNativeChatWaitingAsks(slots, { older: olderUnloaded, newer: newerUnloaded })
  const sides = useAskSides(asks, range, scrollRef, newerUnloaded)
  // An ask with no row loaded opens as its item, where it can be answered too.
  const go = ({ place, home, uid, ownerBotId }: NativeChatWaitingAsk): void =>
    place ? onJump(place) : openBotItem(home, uid, ownerBotId)
  return asks.length ? <Island asks={asks} sides={sides} scrollRef={scrollRef} go={go} /> : null
}

function Island({
  asks,
  sides,
  scrollRef,
  go
}: {
  asks: readonly NativeChatWaitingAsk[]
  sides: readonly (Side | null)[]
  scrollRef: ScrollRef
  go: (ask: NativeChatWaitingAsk) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [pane, setPane] = useState<HTMLElement | null>(null)
  const typing = useRef<Element | null>(null)
  const open = pane !== null
  // An answer elsewhere can leave one while the list is open: it stays a list until closed.
  const listed = open || asks.length > 1
  const shown = open || sides.some((side) => side !== null)
  const newest = asks[0]!
  const count = t('components.native-chat.needsYou.waiting', '{{count}} need you', {
    count: asks.length,
    defaultValue_one: '{{count}} needs you'
  })
  const tag = asks.length > 1 ? count : t('components.native-chat.needsYou.tag', 'Needs you')
  const Icon = listed ? ChevronUp : sides[0] === 'below' ? ArrowDown : ArrowUp
  const pill = (
    <button
      type="button"
      data-native-chat-needs-you-island=""
      data-shown={shown}
      inert={!shown}
      aria-hidden={!shown || undefined}
      aria-label={`${tag}: ${newest.question}`}
      title={newest.question}
      onMouseDown={keepFocusOnPress}
      onClick={listed ? undefined : () => go(newest)}
      className={cn(
        NATIVE_CHAT_FLOATING_BUTTON_CLASS,
        'min-w-0 max-w-90 gap-2 px-3 text-xs',
        open && 'invisible'
      )}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-agent-question" />
      <span className="shrink-0 font-medium">{tag}</span>
      <span className="min-w-0 truncate">{newest.question}</span>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  )
  if (!listed) {
    return pill
  }
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          typing.current = document.activeElement
        }
        setPane(next ? scrollRef.current : null)
      }}
    >
      <DropdownMenuTrigger asChild>{pill}</DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        // Over the pill, so the island itself seems to grow.
        sideOffset={-32}
        collisionBoundary={pane}
        collisionPadding={8}
        aria-label={count}
        className="flex w-90 max-w-(--radix-dropdown-menu-content-available-width) flex-col overflow-hidden rounded-2xl p-1.5 pb-0"
        onCloseAutoFocus={(event) => {
          const target = typing.current
          if (target instanceof HTMLElement && target.isConnected && target !== document.body) {
            event.preventDefault()
            target.focus({ preventScroll: true })
          }
        }}
      >
        {/* Six rows, then it scrolls. */}
        <div className="scrollbar-sleek max-h-51 min-h-0 overflow-y-auto">
          {asks.map((ask) => (
            <DropdownMenuItem
              key={ask.uid}
              title={ask.question}
              className="h-8.5 gap-4 rounded-[10px]"
              onSelect={() => go(ask)}
            >
              <span className="min-w-0 flex-1 truncate">{ask.question}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatUiShortTimeAgo(ask.askedAt, locale)}
              </span>
            </DropdownMenuItem>
          ))}
        </div>
        <div
          aria-hidden
          className="flex h-9 shrink-0 items-center gap-2 px-2.5 text-xs text-muted-foreground"
          onClick={() => setPane(null)}
        >
          <span className="size-2 shrink-0 rounded-full bg-agent-question" />
          <span className="flex-1">{count}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
