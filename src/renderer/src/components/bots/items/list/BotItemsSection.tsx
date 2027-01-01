// The Items tab's list part: the bot's items grouped, Orca's own asks leading Needs you whatever the item
// read says, then what it says of items: all clear above them; loading, failed, a new bot or nothing matching below.
import { useMemo } from 'react'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  filterBotLiveWorkingRowsByQuery,
  type BotLiveWorkingRow
} from '#shared/bots/items/bot-item-live-working'
import type { BotSearchRange } from '#shared/bots/sidebar/bot-sidebar-search'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'
import {
  BOT_ITEM_NO_FILTER,
  isBotItemFilterOn,
  type BotItemFilter,
  type BotItemGroups
} from '../../../../../../shared/bots/bot-item-groups'
import { BotItemsAllClear } from './BotItemsAllClear'
import { BotItemsList } from './BotItemsList'
import { BotItemsLoading } from './BotItemsLoading'
import { BotItemsReadFailed } from './BotItemsReadFailed'
import { botLiveWorkingTitle } from './BotLiveWorkingRowView'
import type { BotItemsSearchResult } from '../../../../../../shared/bots/items/bot-items-search'
import type { BotItemsShownList } from './use-bot-items-shown-list'
import type { BotNeedsYouAsks } from '../../needs-you/BotNeedsYouSection'
import type { BotHostReadState } from '../../hosts/use-bot-host-read'

const NO_GROUPS: BotItemGroups = {
  needs_you: [],
  working: [],
  waiting: [],
  planned: [],
  snoozed: [],
  stale: [],
  closed: []
}
const NO_LIVE_WORKING: readonly BotLiveWorkingRow[] = []

export function BotItemsSection({
  bot,
  list,
  listKey,
  seenEventId,
  filter,
  onFilter,
  now,
  focusUid,
  onOpen,
  botRead,
  asks,
  offline,
  focusFallback,
  scroller,
  personMark = null,
  teammate = null,
  search = null,
  liveWorking = NO_LIVE_WORKING,
  onOpenLiveWorking
}: {
  bot: Bot
  list: BotItemsShownList
  listKey: string
  /** Null until the first read says where the seen mark was. */
  seenEventId: string | null
  filter: BotItemFilter
  onFilter: (filter: BotItemFilter) => void
  now: number
  /** The row Back returns to: shown, focused and scrolled to once. */
  focusUid: string | null
  onOpen: (item: BotItem) => void
  /** The bot's own item read. */
  botRead: { state: BotHostReadState; retry: () => void }
  /** Orca's asks; they lead Needs you whatever the item read says. */
  asks: BotNeedsYouAsks
  offline: boolean
  focusFallback: React.RefObject<HTMLElement | null>
  /** The panel's scroller, for windowing long groups. */
  scroller?: React.RefObject<HTMLDivElement | null>
  /** Each row's person before its age (`botItemPersonMark`): the list shows everyone's. */
  personMark?: ((item: BotItem) => string | null) | null
  /** The teammate whose items the list shows, by name. */
  teammate?: string | null
  /** Active search state when filtering loaded items by title or number. */
  search?: {
    query: string
    result: BotItemsSearchResult | null
    liveResult?: {
      rows: readonly BotLiveWorkingRow[]
      matches: ReadonlyMap<string, readonly BotSearchRange[]>
    } | null
    enterTargetUid?: string | null
    enterTargetLiveKey?: string | null
    onClear: () => void
  } | null
  liveWorking?: readonly BotLiveWorkingRow[]
  onOpenLiveWorking?: (row: BotLiveWorkingRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { items, shown, staleDays } = list
  // Rows wait for the seen mark as the tab opened, so none flashes as changed.
  const read = seenEventId === null ? null : list.read
  const searchResult = search?.result ?? null
  const providedLiveSearch = search?.liveResult
  const searchQuery = search?.query ?? ''
  const searching = searchResult !== null
  const groups = read ? (searchResult?.groups ?? list.groups) : NO_GROUPS
  const computedLiveSearch = useMemo(
    () =>
      providedLiveSearch === undefined && searching && searchQuery && read
        ? filterBotLiveWorkingRowsByQuery(liveWorking, searchQuery, (row) =>
            botLiveWorkingTitle(row, t)
          )
        : null,
    [providedLiveSearch, searching, searchQuery, read, liveWorking, t]
  )
  const liveSearch = providedLiveSearch !== undefined ? providedLiveSearch : computedLiveSearch
  const shownLiveWorking = read ? (liveSearch ? liveSearch.rows : liveWorking) : NO_LIVE_WORKING
  const filtered = isBotItemFilterOn(filter)
  const asking = asks.needs.length + asks.stoppedForSignIn.length > 0
  const activeAsks = asking ? asks : undefined
  const openItem = useLatestHandler(onOpen)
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
    if (searching) {
      return searchResult.matches.size === 0 && shownLiveWorking.length === 0 ? (
        <div
          role="status"
          className="flex flex-col items-center gap-2 px-6 py-10 text-center text-xs text-muted-foreground"
        >
          <span className="max-w-full break-words">
            {t('bots.items.search.noMatches', 'No items match “{{query}}”.', {
              query: search!.query.trim()
            })}
          </span>
          <Button variant="outline" size="xs" onClick={search!.onClear}>
            {t('bots.search.clear', 'Clear search')}
          </Button>
        </div>
      ) : null
    }
    if (items.length === 0 && teammate) {
      return (
        <p className="px-2 py-10 text-left text-xs text-muted-foreground">
          {t('bots.items.empty.person', 'No items from {{name}}.', { name: teammate })}
        </p>
      )
    }
    if (items.length === 0 && !filtered) {
      if (shownLiveWorking.length > 0 && !asking) {
        return null
      }
      return asking ? (
        <p className="px-2 py-1.5 text-left text-xs text-muted-foreground">
          {t(
            'bots.items.empty.short',
            'No items yet. When {{bot}} takes something on, it shows up here.',
            { bot: bot.name }
          )}
        </p>
      ) : (
        // Icon and title on one row, the body below: all flush on the rows' and section headers' left rail.
        // Why -mt-3.5: the empty list above keeps its gap, so this sits one section gap under the header, as loading does.
        <div className="-mt-3.5 flex flex-col gap-2 px-2 py-1.5 text-left text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <ListChecks className="size-4 shrink-0" />
            <b className="text-[13px] font-medium text-foreground">
              {t('bots.items.empty.title', 'No items yet')}
            </b>
          </div>
          {t(
            'bots.items.empty.body',
            'When {{bot}} takes on something for you, it shows up here with what it is doing and what it needs from you.',
            { bot: bot.name }
          )}
        </div>
      )
    }
    if (asking || shownLiveWorking.length > 0) {
      return null
    }
    return filtered && shown.length === 0 ? (
      <FilteredEmpty onClear={() => onFilter(BOT_ITEM_NO_FILTER)} />
    ) : null
  }
  // Paused and offline say so elsewhere; the line leads the folded sections rather than trailing them.
  const allClear =
    read !== null &&
    items.length > 0 &&
    !searching &&
    !asking &&
    !filtered &&
    !bot.paused &&
    !offline &&
    groups.needs_you.length === 0 &&
    groups.working.length === 0 &&
    shownLiveWorking.length === 0
  return (
    <>
      {/* Mounted in every read state, so an ask keeps its place and focus as items arrive. */}
      <BotItemsList
        allClear={allClear ? <BotItemsAllClear /> : null}
        bot={bot}
        groups={groups}
        listKey={listKey}
        seenEventId={seenEventId ?? ''}
        closedTotal={list.closedTotal}
        onMoreClosed={list.loadMoreClosed}
        staleDays={staleDays}
        now={now}
        focusUid={focusUid}
        onOpen={openItem}
        asks={activeAsks}
        offline={offline}
        focusFallback={focusFallback}
        scroller={scroller}
        personMark={personMark}
        searchMatches={searchResult?.matches ?? null}
        enterTargetUid={search?.enterTargetUid ?? null}
        enterTargetLiveKey={search?.enterTargetLiveKey ?? null}
        numberItems={shown}
        liveWorking={shownLiveWorking}
        liveWorkingMatches={liveSearch?.matches ?? null}
        onOpenLiveWorking={onOpenLiveWorking}
      />
      {itemsNote()}
    </>
  )
}

/** Needs you only, with nothing needing the owner. */
function FilteredEmpty({ onClear }: { onClear: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-xs text-muted-foreground">
      {t('bots.items.empty.needsYou', 'Nothing needs you.')}
      <Button variant="outline" size="xs" onClick={onClear}>
        {t('bots.items.filter.clearAll', 'Clear filters')}
      </Button>
    </div>
  )
}
