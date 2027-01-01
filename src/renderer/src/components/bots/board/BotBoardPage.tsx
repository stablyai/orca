// Every bot's items on one board, a column per status. It reads what each bot's own Items read, and an
// open item is the same pane, beside the columns.
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ListChecks } from 'lucide-react'
import { RailPage, RailPageBody, RailPageNotice } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { useTranslate } from '@/i18n/use-translate'
import { isSameBot } from '@/lib/bot-hosts'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { appStoreActions } from '@/store/actions'
import { BOT_ITEM_GROUP_IDS, isBotItemUnseen } from '#shared/bots/bot-item-groups'
import { BOT_ITEM_BOARD_COLUMN_IDS } from '#shared/bots/items/bot-item-board'
import { createBotItemsSearchIndex } from '#shared/bots/items/bot-items-search'
import type { BotItem, BotItemStatus } from '#shared/bots/items/bot-items'
import { botErrorMessage } from '../core/bot-presentation'
import { BotGroupItemsFilteredEmpty } from '../groups/BotGroupItemsFilteredEmpty'
import { BotItemPane } from '../items/BotItemPane'
import { BotItemOwnerCheck } from '../items/bot-item-owner-check'
import { botItemsByBot, setBotItemsStatus } from '../items/list/bot-item-bulk-writes'
import { BotItemsReadFailed } from '../items/list/BotItemsReadFailed'
import { useBotItemSnoozing } from '../items/status/BotItemSnooze'
import { useBotItemStatusNotes } from '../items/status/BotItemStatusNoteDialog'
import { BotBoardCard, type BotBoardCardActions } from './BotBoardCard'
import { BotBoardColumn } from './BotBoardColumn'
import { BotBoardSearchOlder } from './BotBoardSearchOlder'
import { BotBoardToolbar } from './BotBoardToolbar'
import { useBotBoard } from './use-bot-board'

/** Escape anywhere but in a field, a menu or the open item, which take their own. */
function usePageEscape(onEscape: () => void): void {
  const escape = useLatestHandler(onEscape)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        (target instanceof Element &&
          target.closest('input, textarea, [contenteditable="true"], [role="dialog"]'))
      ) {
        return
      }
      event.preventDefault()
      escape()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [escape])
}

export default function BotBoardPage(): React.JSX.Element {
  const t = useTranslate()
  const board = useBotBoard()
  const { merged, walk, openBot, now, members, unreachable, botIds } = board
  const closePage = appStoreActions.closeBotBoardPage
  const [query, setQuery] = useState('')
  const search = useMemo(() => createBotItemsSearchIndex(merged.list.groups), [merged.list.groups])
  const found = useMemo(() => search(query), [search, query])
  const groups = found?.groups ?? merged.list.groups

  const setStatus = (items: readonly BotItem[], to: BotItemStatus, note?: string): void => {
    void Promise.all(
      botItemsByBot(items, merged.botOf).map(([bot, mine]) =>
        setBotItemsStatus(
          bot,
          mine.map((item) => item.uid),
          to,
          note
        )
      )
    ).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const notes = useBotItemStatusNotes(setStatus)
  const snoozing = useBotItemSnoozing(merged.botOf)
  const onOpen = useLatestHandler(board.openItem)
  const onStatus = useLatestHandler((item: BotItem, to: BotItemStatus) => notes.move([item], to))
  const actions = useMemo<BotBoardCardActions>(
    () => ({ onOpen, onStatus, snoozing }),
    [onOpen, onStatus, snoozing]
  )

  const closeItem = (): void => {
    const left = walk.close()
    // The card that opened it, when it is still on the board.
    requestAnimationFrame(() => {
      const card = left
        ? document.querySelector<HTMLElement>(`[data-bot-board-item="${CSS.escape(left.uid)}"]`)
        : null
      card?.querySelector<HTMLElement>('[data-bot-board-open]')?.focus({ preventScroll: true })
    })
  }
  usePageEscape(() => (walk.uid ? closeItem() : closePage()))

  const empty =
    merged.ready &&
    merged.list.closedTotal === 0 &&
    BOT_ITEM_GROUP_IDS.every((id) => merged.list.groups[id].length === 0)
  const noMatch = found !== null && BOT_ITEM_GROUP_IDS.every((id) => found.groups[id].length === 0)
  const readClosed = merged.list.closedEnded ? null : merged.list.loadMoreClosed
  const notices = [
    merged.failedRetry ? (
      <BotItemsReadFailed key="failed" stale={merged.ready} onRetry={merged.failedRetry} />
    ) : null,
    unreachable.length > 0 ? (
      <p key="offline" className="px-2 text-xs text-muted-foreground">
        {t('bots.board.offlineBots', 'Not shown while their computer is offline: {{names}}', {
          names: unreachable.map((bot) => bot.name).join(', ')
        })}
      </p>
    ) : null
  ].filter((notice) => notice !== null)

  return (
    <RailPage as="main" tabIndex={-1} className="outline-none">
      {merged.readers}
      <RailPageHeader
        title={t('bots.board.title', 'Bot board')}
        close={{
          label: t('bots.board.close', 'Close bot board'),
          tooltip: t('auto.components.skills.SkillsPage.closeTooltip', 'Close · Esc'),
          onClose: closePage
        }}
      />
      <BotBoardToolbar
        bots={members}
        openCounts={merged.openCounts}
        botIds={botIds}
        onBotIds={board.setBotIds}
        query={query}
        onQuery={setQuery}
      />
      {notices.length > 0 ? <RailPageNotice>{notices}</RailPageNotice> : null}
      <RailPageBody className="relative flex-row">
        {empty && botIds ? (
          <div className="flex-1">
            <BotGroupItemsFilteredEmpty
              bots={members.filter((bot) => botIds.includes(bot.id))}
              needsYou={false}
              groupName={null}
              onClear={() => board.setBotIds([])}
            />
          </div>
        ) : empty || noMatch ? (
          <div className="flex flex-1 flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
            <ListChecks className="size-5" />
            <p role="status" className="text-[13px] font-medium text-foreground">
              {noMatch
                ? t('bots.items.search.noMatches', 'No items match “{{query}}”.', {
                    query: query.trim()
                  })
                : t('bots.items.empty.title', 'No items yet')}
            </p>
            {noMatch && readClosed ? <BotBoardSearchOlder onRead={readClosed} /> : null}
          </div>
        ) : (
          <div
            data-bot-board=""
            className="scrollbar-sleek flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto px-(--rail-page-gutter) py-3"
          >
            {merged.ready || merged.shown.length > 0 || merged.failedRetry ? (
              BOT_ITEM_BOARD_COLUMN_IDS.map((id) => (
                <BotBoardColumn
                  key={id}
                  id={id}
                  groups={groups}
                  searching={found !== null}
                  closedTotal={merged.list.closedTotal}
                  onReadClosed={readClosed}
                  renderCard={(item, fold) => {
                    const bot = merged.botOf(item)
                    return (
                      <BotBoardCard
                        key={item.uid}
                        bot={bot}
                        item={item}
                        stale={fold === 'stale'}
                        unseen={isBotItemUnseen(item, merged.seenOf(item))}
                        open={walk.uid === item.uid}
                        now={now}
                        match={found?.matches.get(item.uid)}
                        actions={actions}
                      />
                    )
                  }}
                />
              ))
            ) : (
              <p role="status" className="text-xs text-muted-foreground">
                {t('bots.items.loading', 'Loading items…')}
              </p>
            )}
          </div>
        )}
        {walk.uid && openBot ? (
          <aside
            aria-label={t('bots.board.details', 'Item details')}
            className="flex w-[min(480px,45%)] min-w-[360px] shrink-0 flex-col border-l border-border bg-background [--bot-item-gutter:16px] [--bot-item-surface:var(--background)] @max-[56rem]/rail-page:absolute @max-[56rem]/rail-page:inset-0 @max-[56rem]/rail-page:z-20 @max-[56rem]/rail-page:w-auto @max-[56rem]/rail-page:border-l-0"
          >
            <BotItemOwnerCheck value={board.checkOwner}>
              <BotItemPane
                bot={openBot}
                uid={walk.uid}
                listed={merged.shown.find((item) => item.uid === walk.uid)}
                walk={walk}
                offline={merged.reads.some((read) => isSameBot(read.bot, openBot) && read.offline)}
                onBack={closeItem}
                backLabel={t('bots.board.title', 'Bot board')}
                named
              />
            </BotItemOwnerCheck>
          </aside>
        ) : null}
      </RailPageBody>
      {notes.dialog}
      {snoozing.dialog}
    </RailPage>
  )
}
