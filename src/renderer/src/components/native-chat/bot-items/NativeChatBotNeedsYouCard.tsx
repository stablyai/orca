import { useRef } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { buttonVariants } from '@/components/ui/button'
import type { BotRef } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { BotItemStatusIcon } from '@/components/bots/items/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import { botItemHostWaitingAsk } from '../../../../../shared/bots/bot-item-question-answers'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useBotItemLiveRead } from './bot-item-live-read'

const INTERACTIVE_CONTROL_SELECTOR =
  'a[href], button, input, select, textarea, [contenteditable="true"], [role="button"], [role="link"]'
const POINTER_DRAG_THRESHOLD_PX = 6

function hasSelectionInside(container: HTMLElement): boolean {
  const selection = container.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.toString().length === 0) {
    return false
  }
  const { anchorNode, focusNode } = selection
  if (
    (anchorNode instanceof Node && container.contains(anchorNode)) ||
    (focusNode instanceof Node && container.contains(focusNode))
  ) {
    return true
  }
  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (selection.getRangeAt(index).intersectsNode(container)) {
      return true
    }
  }
  return false
}

/** One asked item: Needs you and Open while the host still waits on this ask; once it does not (an
 *  answer, a newer ask, a close) the item's status and the status row's open icon. */
function NeedsYouRow({
  item,
  home,
  itemBot,
  ownerBotId
}: {
  item: NativeChatBotAskedItem
  home: BotRef | null
  itemBot: BotRef | null
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const live = useBotItemLiveRead(itemBot, item.uid)
  const pointerDownRef = useRef<{ x: number; y: number; dragged: boolean } | null>(null)
  const spacePressedRef = useRef(false)
  // An answer to one line of several moves the item on while the ask still waits, so the ask
  // decides, not the status.
  const waiting =
    !live ||
    (item.questionId
      ? botItemHostWaitingAsk(live) === item.questionId
      : live.status === 'needs_you')
  const statusLabel = waiting
    ? t('components.native-chat.needsYou.tag', 'Needs you')
    : botItemStatusName(live.status, t)
  const questionText = botItemQuestionLine(item.question) || item.question
  const openLabel = t('components.native-chat.needsYou.open', 'Open')
  const openItem = home ? () => openBotItem(home, item.uid, ownerBotId) : null
  const rowLabel = openItem
    ? [statusLabel, questionText, openLabel].filter(Boolean).join(', ')
    : undefined

  const handlePointerDown = openItem
    ? (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button === 0) {
          pointerDownRef.current = { x: event.clientX, y: event.clientY, dragged: false }
        }
      }
    : undefined

  const handlePointerMove = openItem
    ? (event: React.PointerEvent<HTMLDivElement>) => {
        const down = pointerDownRef.current
        if (
          down &&
          !down.dragged &&
          Math.hypot(event.clientX - down.x, event.clientY - down.y) > POINTER_DRAG_THRESHOLD_PX
        ) {
          down.dragged = true
        }
      }
    : undefined

  const handleClick = openItem
    ? (event: React.MouseEvent<HTMLDivElement>) => {
        const down = pointerDownRef.current
        pointerDownRef.current = null
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
          return
        }
        const interactive =
          event.target instanceof Element
            ? event.target.closest(INTERACTIVE_CONTROL_SELECTOR)
            : null
        if (interactive && interactive !== event.currentTarget) {
          return
        }
        if (
          down &&
          event.detail > 0 &&
          (down.dragged ||
            Math.hypot(event.clientX - down.x, event.clientY - down.y) > POINTER_DRAG_THRESHOLD_PX)
        ) {
          return
        }
        if (hasSelectionInside(event.currentTarget)) {
          return
        }
        openItem()
      }
    : undefined

  const handleKeyDown = openItem
    ? (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (
          event.target !== event.currentTarget ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        ) {
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (!event.repeat) {
            openItem()
          }
        } else if (event.key === ' ') {
          event.preventDefault()
          spacePressedRef.current = true
        }
      }
    : undefined

  const handleKeyUp = openItem
    ? (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== ' ') {
          return
        }
        const pressed = spacePressedRef.current
        spacePressedRef.current = false
        if (
          !pressed ||
          event.target !== event.currentTarget ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        ) {
          return
        }
        event.preventDefault()
        openItem()
      }
    : undefined

  return (
    <div
      data-bot-needs-you=""
      role={openItem ? 'button' : undefined}
      tabIndex={openItem ? 0 : undefined}
      aria-label={rowLabel}
      className={cn(
        'flex items-center gap-2 py-1',
        openItem &&
          'group/needs-you -mx-1.5 cursor-pointer rounded-md px-1.5 transition-colors hover:bg-accent/20 focus-visible:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:focus-visible:outline forced-colors:focus-visible:outline-2 forced-colors:focus-visible:-outline-offset-2 forced-colors:focus-visible:outline-[Highlight]'
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerCancel={
        openItem
          ? () => {
              pointerDownRef.current = null
            }
          : undefined
      }
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={
        openItem
          ? () => {
              spacePressedRef.current = false
            }
          : undefined
      }
    >
      {waiting ? (
        <span className="shrink-0 rounded-full bg-agent-question/[0.12] px-1.5 py-px text-xs font-medium text-agent-question-text dark:text-agent-question">
          {statusLabel}
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-1 py-px text-xs text-muted-foreground">
          {/* A newer ask holds the orange tag; this one's dot stays grey. */}
          <BotItemStatusIcon status={live.status} stale />
          {statusLabel}
        </span>
      )}
      <p
        title={item.question}
        className={cn(
          'min-w-0 grow truncate text-sm',
          waiting
            ? 'text-chat-foreground-strong'
            : cn(
                'text-chat-foreground',
                openItem &&
                  'transition-colors group-hover/needs-you:text-chat-foreground-strong group-focus-visible/needs-you:text-chat-foreground-strong'
              )
        )}
      >
        {questionText}
      </p>
      {!openItem ? null : waiting ? (
        <span
          aria-hidden
          className={cn(
            buttonVariants({ size: 'xs', variant: 'outline' }),
            'shrink-0 group-hover/needs-you:border-muted-foreground/35 group-hover/needs-you:bg-accent group-hover/needs-you:text-accent-foreground group-focus-visible/needs-you:border-muted-foreground/35 group-focus-visible/needs-you:bg-accent group-focus-visible/needs-you:text-accent-foreground dark:group-hover/needs-you:bg-input/50 dark:group-focus-visible/needs-you:bg-input/50'
          )}
        >
          {openLabel}
        </span>
      ) : (
        <span
          aria-hidden
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors group-hover/needs-you:bg-accent group-hover/needs-you:text-accent-foreground group-focus-visible/needs-you:bg-accent group-focus-visible/needs-you:text-accent-foreground dark:group-hover/needs-you:bg-accent/50 dark:group-focus-visible/needs-you:bg-accent/50"
        >
          <ArrowUpRight className="size-3" aria-hidden />
        </span>
      )}
    </div>
  )
}

export function NativeChatBotNeedsYouCards({
  items,
  ownerBotId
}: {
  items: readonly NativeChatBotAskedItem[]
  ownerBotId?: string
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  // The bot that owns the items: the note's owner, else this bot's own chat's (a group owns none).
  const itemBot = home && ownerBotId ? { hostId: home.hostId, id: ownerBotId } : bot
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NeedsYouRow
          key={item.questionId ?? item.uid}
          item={item}
          home={home}
          itemBot={itemBot}
          ownerBotId={ownerBotId}
        />
      ))}
    </div>
  )
}
