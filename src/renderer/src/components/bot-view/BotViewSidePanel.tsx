// The Bots page's right panel: the selected item as the bot's own Items panel draws it, or one of the
// bot's chats (BotViewSessionBody), with where it stands among the page's asks. Open in bot goes there.
import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react'
import { registerDictationInputOwner } from '@/components/dictation/dictation-insertion-target'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { BotAvatar } from '../bots/BotAvatar'
import { BotItemAnswerSentContext } from '../bots/items/bot-item-answer-sent'
import {
  canBotItemPaneTakeFocus,
  typeIntoBotItemComment
} from '../bots/items/bot-item-comment-typing'
import { BotItemLinkOpenedContext } from '../bots/items/bot-item-link-opened'
import { BotItemView } from '../bots/items/BotItemView'
import { openBotItem } from '../bots/items/bot-item-open'
import type { BotItemCommentBoxHandle } from '../bots/items/use-bot-item-comment-box-handle'
import { openBotFromSidebar } from '../bots/BotRow'
import type { BotViewSelection } from './bot-view-selection'
import { BotViewSessionBody } from './BotViewSessionBody'

type ItemSelection = Extract<BotViewSelection, { kind: 'item' }>

function ItemBody({
  selection,
  onAnswered,
  onClose
}: {
  selection: ItemSelection
  onAnswered: () => void
  onClose: () => void
}): React.JSX.Element {
  const paneRef = useRef<HTMLDivElement | null>(null)
  const commentRef = useRef<BotItemCommentBoxHandle | null>(null)
  useEffect(() => {
    const pane = paneRef.current
    return pane
      ? registerDictationInputOwner(pane, { focusInput: () => commentRef.current?.focus() })
      : undefined
  }, [])
  return (
    <div
      ref={paneRef}
      data-bot-item-pane=""
      tabIndex={-1}
      className="@container/item-pane flex min-h-0 flex-1 flex-col outline-none [--bot-item-gutter:16px] [--bot-item-surface:var(--color-panel-surface)]"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') {
          typeIntoBotItemComment(event, paneRef.current, commentRef.current)
        }
      }}
    >
      {/* A sent answer settles the item and moves on to the next ask; an opened link leaves the page. */}
      <BotItemAnswerSentContext value={onAnswered}>
        <BotItemLinkOpenedContext value={onClose}>
          <BotItemView
            key={selection.uid}
            bot={selection.bot}
            uid={selection.uid}
            takeFocus={canBotItemPaneTakeFocus}
            commentRef={commentRef}
          />
        </BotItemLinkOpenedContext>
      </BotItemAnswerSentContext>
    </div>
  )
}

/** Where this ask stands among all the page's asks, and a step to the one before or after. */
function WaitingBar({
  selection,
  waiting,
  onSelect
}: {
  selection: BotViewSelection
  waiting: readonly BotViewSelection[]
  onSelect: (selection: BotViewSelection) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (waiting.length === 0) {
    return null
  }
  const index = waiting.findIndex((entry) => entry.key === selection.key)
  const count = waiting.length
  const previous = index === -1 ? waiting.at(-1) : waiting[(index - 1 + count) % count]
  const next = index === -1 ? waiting[0] : waiting[(index + 1) % count]
  const alone = index !== -1 && count === 1
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-1.5 text-xs">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-warning-text" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {index !== -1
          ? t('components.botView.waitingPosition', 'Waiting on you · {{index}} of {{count}}', {
              index: index + 1,
              count
            })
          : t('components.botView.waitingTotal', '{{count}} waiting on you', {
              count,
              defaultValue_one: '{{count}} waiting on you'
            })}
      </span>
      <Button
        variant="ghost-muted"
        size="icon-xs"
        disabled={alone || !previous}
        onClick={() => previous && onSelect(previous)}
        aria-label={t('components.botView.previousWaiting', 'Previous ask')}
      >
        <ChevronLeft aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost-muted"
        size="icon-xs"
        disabled={alone || !next}
        onClick={() => next && onSelect(next)}
        aria-label={t('components.botView.nextWaiting', 'Next ask')}
      >
        <ChevronRight aria-hidden className="size-3.5" />
      </Button>
    </div>
  )
}

export function BotViewSidePanel({
  selection,
  waiting,
  onSelect,
  onAnswered,
  onClose
}: {
  selection: BotViewSelection
  /** Every ask the page can answer here, in the page's order. */
  waiting: readonly BotViewSelection[]
  onSelect: (selection: BotViewSelection) => void
  /** This ask was answered: `closeIfNone` closes the panel when no other ask waits. */
  onAnswered: (answeredKey: string, closeIfNone: boolean) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { bot } = selection
  const answered = useLatestHandler((): void =>
    onAnswered(selection.key, selection.kind === 'item')
  )
  const offline = useBotHostOffline(bot.hostId)
  const openInBot = (): void => {
    if (selection.kind === 'item') {
      openBotFromSidebar(bot, () => openBotItem(bot, selection.uid, selection.ownerBotId))
    } else {
      selection.openInBot()
    }
  }
  return (
    <aside
      aria-label={selection.kind === 'item' ? selection.title : selection.place}
      className="flex w-[440px] min-w-0 shrink-0 flex-col border-l border-border bg-panel-surface"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2">
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-full text-[9px]" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {selection.kind === 'session' ? `${bot.name} · ${selection.place}` : bot.name}
        </span>
        {offline ? (
          <span className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {t('bots.offline', 'Offline')}
          </span>
        ) : null}
        <Button variant="ghost-muted" size="xs" onClick={openInBot}>
          <span>{t('activityInbox.openInBot', 'Open in bot')}</span>
          <ExternalLink className="size-3" aria-hidden />
        </Button>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          onClick={onClose}
          aria-label={t('common.close', 'Close')}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      <WaitingBar selection={selection} waiting={waiting} onSelect={onSelect} />
      <fieldset disabled={offline} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {selection.kind === 'item' ? (
          <ItemBody
            key={selection.key}
            selection={selection}
            onAnswered={answered}
            onClose={onClose}
          />
        ) : (
          <BotViewSessionBody key={selection.key} selection={selection} onAnswered={answered} />
        )}
      </fieldset>
    </aside>
  )
}
