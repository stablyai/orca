// The Items tab's list part: the bot's items grouped, Orca's own asks leading Needs you whatever the item
// read says, then what it says of items: all clear above them; loading, failed, a new bot or nothing matching below.
import { ListChecks, MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  BOT_ITEM_NO_FILTER,
  isBotItemFilterOn,
  type BotItemFilter,
  type BotItemGroups
} from '../../../../../shared/bots/bot-item-groups'
import { BotItemsAllClear } from './BotItemsAllClear'
import type { BotItemBackState } from './use-bot-item-back-focus'
import { BotItemsList } from './BotItemsList'
import { BotItemsLoading } from './BotItemsLoading'
import { BotItemsReadFailed } from './BotItemsReadFailed'
import type { BotItemsShownList } from './use-bot-items-shown-list'
import type { BotNeedsYouAsks } from '../BotNeedsYouSection'
import type { BotHostReadState } from '../use-bot-host-read'
import { openBotSession } from '../bot-session-open'

const NO_GROUPS: BotItemGroups = {
  needs_you: [],
  working: [],
  waiting: [],
  planned: [],
  snoozed: [],
  stale: [],
  closed: []
}

export function BotItemsSection({
  bot,
  list,
  seenEventId,
  filter,
  onFilter,
  now,
  focusUid,
  backState,
  onOpen,
  botRead,
  asks,
  offline,
  focusFallback,
  scroller,
  personMark = null,
  teammate = null
}: {
  bot: Bot
  list: BotItemsShownList
  /** Null until the first read says where the seen mark was. */
  seenEventId: string | null
  filter: BotItemFilter
  onFilter: (filter: BotItemFilter) => void
  now: number
  /** The row Back returns to: shown, focused and scrolled to once. */
  focusUid: string | null
  backState?: BotItemBackState
  onOpen: (item: BotItem) => void
  /** The bot's own item read. */
  botRead: { state: BotHostReadState; retry: () => void }
  /** Orca's asks; they lead Needs you whatever the item read says. */
  asks: BotNeedsYouAsks
  offline: boolean
  focusFallback: React.RefObject<HTMLElement | null>
  /** The panel's scroller, for windowing long groups. */
  scroller?: React.RefObject<HTMLDivElement | null>
  /** Each row's person under its title (`botItemPersonMark`): the list shows everyone's. */
  personMark?: ((item: BotItem) => string | null) | null
  /** The teammate whose items the list shows, by name. */
  teammate?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const { items, shown, staleDays } = list
  // Rows wait for the seen mark as the tab opened, so none flashes as changed.
  const read = seenEventId === null ? null : list.read
  const groups = read ? list.groups : NO_GROUPS
  const filtered = isBotItemFilterOn(filter)
  const asking = asks.needs.length + asks.stoppedForSignIn.length > 0
  // Every message here speaks for items only; the asks above it stand on their own.
  const itemsNote = (): React.ReactNode => {
    if (!read) {
      return botRead.state === 'failed' ? (
        <BotItemsReadFailed onRetry={botRead.retry} />
      ) : (
        // Needs you shows only for counted asks; runs a sign-in stopped, alone, leave it out.
        <BotItemsLoading afterAsks={asks.needs.length > 0} />
      )
    }
    if (asking) {
      return null
    }
    if (items.length === 0 && teammate) {
      return (
        <p className="px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {t('bots.items.empty.person', 'No items from {{name}}.', { name: teammate })}
        </p>
      )
    }
    if (items.length === 0 && !filtered) {
      const home = bot.chatSessionId
      return offline || bot.paused ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {t(
            'bots.items.empty.short',
            'No items yet. When {{bot}} takes something on, it shows up here.',
            { bot: bot.name }
          )}
        </p>
      ) : (
        <div className="@container/empty -mt-3.5 grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 px-2 py-1.5 text-xs text-muted-foreground">
          <ListChecks className="size-4" />
          <h3 className="text-[13px] font-medium text-foreground">
            {t('bots.items.empty.title', 'No items yet')}
          </h3>
          <p className="col-start-2 [overflow-wrap:anywhere]">
            {t(
              'bots.items.empty.body',
              'Ask {{bot}} to track a task in chat. Progress and questions appear here.',
              { bot: bot.name }
            )}
          </p>
          {home ? (
            <Button
              size="xs"
              variant="outline"
              className="col-start-2 mt-1 max-w-full justify-self-start"
              onClick={() => openBotSession(bot, home)}
            >
              <MessageSquare className="@max-[15rem]/empty:hidden" />
              <span className="truncate">{t('bots.items.empty.openHome', 'Open Home Chat')}</span>
            </Button>
          ) : null}
        </div>
      )
    }
    return filtered && shown.length === 0 ? (
      <FilteredEmpty needsYou={filter.needsYou} onClear={() => onFilter(BOT_ITEM_NO_FILTER)} />
    ) : null
  }
  // Paused and offline say so elsewhere; the line leads the folded sections rather than trailing them.
  const allClear =
    read !== null &&
    items.length > 0 &&
    !asking &&
    !filtered &&
    !bot.paused &&
    !offline &&
    groups.needs_you.length === 0 &&
    groups.working.length === 0
  return (
    <>
      {/* Mounted in every read state, so an ask keeps its place and focus as items arrive. */}
      <BotItemsList
        allClear={allClear ? <BotItemsAllClear /> : null}
        bot={bot}
        groups={groups}
        seenEventId={seenEventId ?? ''}
        closedTotal={list.closedTotal}
        onMoreClosed={list.loadMoreClosed}
        staleDays={staleDays}
        now={now}
        focusUid={focusUid}
        backState={backState}
        onOpen={onOpen}
        asks={asks}
        offline={offline}
        focusFallback={focusFallback}
        scroller={scroller}
        personMark={personMark}
      />
      {itemsNote()}
    </>
  )
}

function FilteredEmpty({
  needsYou,
  onClear
}: {
  needsYou: boolean
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="-mt-3.5 flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
      {needsYou
        ? t('bots.items.empty.needsYou', 'Nothing needs you.')
        : t('bots.items.empty.filtered', 'No items match.')}
      <Button variant="outline" size="xs" onClick={onClear}>
        {t('bots.items.filter.clearAll', 'Clear filters')}
      </Button>
    </div>
  )
}
