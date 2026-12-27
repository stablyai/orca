// Beside the worker chip: which item the part of the chat in view is about, with the previous and
// next item in the conversation on either side.
import { useCallback, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { NativeChatBotItemName } from '../../bot-items/NativeChatBotItemCardHeader'
import {
  nativeChatItemMentions,
  type NativeChatItemRun
} from '../../conversation/slots/native-chat-item-runs'
import { WORKER_DOCK_SURFACE_CLASS } from '../../tools/tasks/dock/WorkerDockPill'
import { useNow } from '@/lib/window-activity/use-now'
import { NativeChatItemList } from './NativeChatItemList'
import {
  isNativeChatItemOpen,
  nativeChatBotChatItems,
  openNativeChatItemCount,
  type NativeChatBotChatItems
} from './native-chat-bot-chat-items'
import type { NativeChatBotItemsRead } from './use-native-chat-bot-chat-items'
import { useNativeChatItemPlaceRequest } from './native-chat-item-place-request'
import { useNativeChatItemPlace, type NativeChatItemPlace } from './use-native-chat-item-place'

const NO_ITEMS: NativeChatItemRun['items'] = []

const BUTTON_CLASS =
  'flex h-6 items-center hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

function StepButton({
  step,
  to,
  goTo
}: {
  step: -1 | 1
  to: NativeChatItemRun | null
  goTo: NativeChatItemPlace['goTo']
}): React.JSX.Element {
  const t = useTranslate()
  const name =
    step === -1
      ? t('components.native-chat.itemPlace.previous', 'Previous item')
      : t('components.native-chat.itemPlace.next', 'Next item')
  const title = to?.items[0]?.title
  const Icon = step === -1 ? ChevronLeft : ChevronRight
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-native-chat-item-step={step}
          aria-label={name}
          // Not `disabled`: a press that reaches the last item would drop keyboard focus.
          aria-disabled={to === null}
          className={cn(
            BUTTON_CLASS,
            'w-7 shrink-0 justify-center text-muted-foreground',
            to === null && 'cursor-default opacity-35 hover:bg-transparent'
          )}
          onClick={() => to && goTo(to)}
        >
          <Icon aria-hidden className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {title ? `${name} · ${title}` : name}
      </TooltipContent>
    </Tooltip>
  )
}

function PlaceItems({
  chatItems,
  read: { bot, sessionId, list, retry },
  now,
  place,
  named
}: {
  chatItems: NativeChatBotChatItems
  read: NativeChatBotItemsRead
  now: number
  place: NativeChatItemPlace | null
  /** The transcript is about some item. */
  named: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const items = place?.current.items ?? NO_ITEMS
  const [first] = items
  const [pane, setPane] = useState<Element | null>(null)
  const findPane = useCallback(
    (button: HTMLButtonElement | null) =>
      setPane(button?.closest('.native-chat-appearance') ?? null),
    []
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={findPane}
          type="button"
          data-native-chat-item-place=""
          className={cn(BUTTON_CLASS, 'group/place min-w-0 flex-1 justify-center gap-1.5 px-2')}
        >
          {first ? (
            // A closed item is folded away in the list, so its status is named here.
            <NativeChatBotItemName item={first} namesStatus={!isNativeChatItemOpen(first, list)} />
          ) : !named ? (
            <span className="truncate">
              {t('components.native-chat.itemPlace.owned', 'Items: {{count}}', {
                count: openNativeChatItemCount(chatItems.own)
              })}
            </span>
          ) : (
            <>
              <span data-native-chat-item-place-dash="" aria-hidden>
                –
              </span>
              <span className="truncate text-chat-foreground-faint">
                {t('components.native-chat.itemPlace.none', 'Not about an item')}
              </span>
            </>
          )}
          {items.length > 1 ? (
            <span className="shrink-0 text-chat-foreground-faint">+{items.length - 1}</span>
          ) : null}
          <ChevronUp
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]/place:rotate-180 motion-reduce:transition-none"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="center"
        side="top"
        sideOffset={8}
        collisionBoundary={pane}
        collisionPadding={8}
        ref={showCurrentItem}
        data-native-chat-item-list=""
        className="max-h-[min(26rem,var(--radix-dropdown-menu-content-available-height))] w-88 max-w-(--radix-dropdown-menu-content-available-width)"
      >
        <NativeChatItemList
          bot={bot}
          sessionId={sessionId}
          items={chatItems}
          current={items}
          now={now}
          retry={retry}
          goTo={place?.goTo}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A long list opens at the item in view. */
function showCurrentItem(list: HTMLDivElement | null): void {
  const row = list?.querySelector('[data-current]')
  requestAnimationFrame(() => row?.scrollIntoView({ block: 'nearest' }))
}

export function NativeChatItemSwitcher({
  read,
  ...props
}: Omit<Parameters<typeof useNativeChatItemPlace>[0], 'isOpen'> & {
  read: NativeChatBotItemsRead
}): React.JSX.Element {
  const t = useTranslate()
  const { bot, sessionId, list } = read
  const now = useNow(60_000)
  const isOpen = useCallback(
    (item: NativeChatItemRun['items'][number]) => isNativeChatItemOpen(item, list),
    [list]
  )
  const place = useNativeChatItemPlace({ ...props, isOpen })
  const { runs } = props
  const mentions = useMemo(() => nativeChatItemMentions(runs), [runs])
  const chatItems = useMemo(
    () =>
      nativeChatBotChatItems({
        list,
        mentions,
        sessionId: sessionId ?? '',
        homeChatId: bot?.chatSessionId ?? null,
        now
      }),
    [list, mentions, sessionId, bot?.chatSessionId, now]
  )
  useNativeChatItemPlaceRequest(sessionId, mentions, place?.goTo)
  const named = mentions.length > 0
  return (
    <div
      role="group"
      aria-label={t('components.native-chat.itemPlace.label', 'Items in this chat')}
      data-native-chat-item-switcher=""
      className={cn(
        WORKER_DOCK_SURFACE_CLASS,
        'z-20 flex divide-x divide-border overflow-hidden rounded-xl text-xs shadow-sm'
      )}
    >
      {place && named ? <StepButton step={-1} to={place.previous} goTo={place.goTo} /> : null}
      <PlaceItems chatItems={chatItems} read={read} now={now} place={place} named={named} />
      {place && named ? <StepButton step={1} to={place.next} goTo={place.goTo} /> : null}
    </div>
  )
}
