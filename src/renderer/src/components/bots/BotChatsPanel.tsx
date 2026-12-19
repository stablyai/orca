// A bot page's Chats tab: search (with a person filter on a shared bot) on top, then every chat as one folded row, its workers behind a chevron.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MessageSquare, Search, X } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { BotWorkerHistory } from './BotWorkerHistory'
import { Input } from '@/components/ui/input'
import { useMeasuredWidth } from '@/components/right-sidebar/layout/right-sidebar-measured-width'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown, useBotHostOffline } from '@/lib/bot-host-views'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import {
  botChatListView,
  botChatMoreMatchesNote,
  botChatTreeStepIsPartial,
  orderChatsTab
} from '../../../../shared/bots/bot-chat-tree-view'
import {
  createBotChatSearchHook,
  type BotChatSearchAsk
} from '../../../../shared/bots/use-bot-chat-search'
import type { BotChatSearchResult } from '../../../../shared/bots/bot-chat-search'
import { openBotSession } from './bot-session-open'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import {
  BotUsageLimitStopsContext,
  indexUsageLimitStops,
  useBotUsageLimitStops
} from './use-bot-usage-limit-stops'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotChatTreeWorkerRow } from './BotChatTreeWorkerRow'
import { BotChatPaging } from './BotChatRowControls'
import { useBotOwnChatTree } from './use-bot-chat-tree'
import { useBotForWorkspace } from './bot-workspace'
import { BotPanelHeader } from './BotPanelHeader'
import { useBotNeedsYouCount, useBotNow } from './use-bot-now'
import { updateBotReporting } from './bot-update-reporting'
import { useBotPictureSetting } from '../settings/bots/use-bot-picture-setting'
import { BotChatsSkeleton } from './BotChatsSkeleton'
import { BotChatsPersonFilter } from './BotChatsPersonFilter'
import { botPersonPickName, useBotPeoplePick } from './BotPersonPickItems'
import {
  botChatPickParam,
  botPersonPick,
  sameBotPersonPick,
  type BotChatPersonPick
} from '../../../../shared/bots/bot-chat-people'

const useBotChatSearch = createBotChatSearchHook({ useCallback, useEffect, useMemo, useState })

const NOTE = 'px-2 pt-1 text-2xs text-muted-foreground [overflow-wrap:anywhere]'
const HEADING = 'px-2 pt-2.5 pb-1 text-xs font-medium text-muted-foreground'

/** Activity's header, for a bot whose server is down: it says why the tab's actions are off. */
function OfflineHeader({ bot }: { bot: Bot }): React.JSX.Element {
  const now = useBotNow(bot)
  const needsYou = useBotNeedsYouCount(bot, now)
  const picture = useBotPictureSetting(bot, (updates) => updateBotReporting(bot, updates))
  return (
    <BotPanelHeader bot={bot} now={{ needsYou, working: now.working }} picture={picture} offline />
  )
}

/** Why this bot's chats couldn't be listed. */
function ChatsReadNote({ retry }: { retry: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className={NOTE} role="status">
      {t('bots.chats.readFailed', "Couldn't read this bot's chats.")}{' '}
      <Button variant="link" size="inlineText" onClick={retry}>
        {t('bots.chats.searchRetry', 'Try again')}
      </Button>
    </p>
  )
}

export default function BotChatsPanel(): React.JSX.Element | null {
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const bot = useBotForWorkspace(workspaceId, hostId)
  return bot ? (
    <BotChatsTab key={botRefKey(bot)} bot={bot} workspaceId={workspaceId ?? undefined} />
  ) : null
}

type BotChatsProps = { bot: Bot; workspaceId?: string }

export function BotChatsTab(props: BotChatsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tabs defaultValue="chats" className="min-h-0 flex-1 gap-0">
      <TabsList size="segmented" className="mx-2 mt-2">
        <TabsTrigger value="chats">{t('bots.chats.title', 'Chats')}</TabsTrigger>
        <TabsTrigger value="history">{t('bots.history.title', 'Worker history')}</TabsTrigger>
      </TabsList>
      <TabsContent
        value="chats"
        forceMount
        className="flex min-h-0 flex-col data-[state=inactive]:hidden"
      >
        <BotChatList {...props} />
      </TabsContent>
      <TabsContent value="history" className="min-h-0 overflow-y-auto scrollbar-sleek">
        <BotWorkerHistory key={`${props.bot.hostId}:${props.bot.id}`} bot={props.bot} />
      </TabsContent>
    </Tabs>
  )
}

function BotChatList({ bot, workspaceId }: BotChatsProps): React.JSX.Element {
  const t = useTranslate()
  const tree = useBotOwnChatTree(bot)
  // Its server is down: the last read shows with its actions off until it's back.
  const offline = useBotHostOffline(bot.hostId)
  const connecting = useBotHostDown(bot.hostId) === 'connecting'
  // The people the filter offers as this viewer sees them, the viewer first; null when unshared.
  const entries = useBotPeoplePick(bot)
  const [picked, setPick] = useState<BotChatPersonPick | null>(null)
  // The viewer's own chats until another pick; a person no longer shared with falls back to it.
  const pick = botPersonPick(entries, picked)
  const own = entries?.[0] !== undefined && sameBotPersonPick(pick, entries[0].pick)
  const pickName = entries && !own ? botPersonPickName(pick, entries) : null
  const chats = useMemo(() => orderChatsTab(tree.chats), [tree.chats])
  // Its home's chats and runs, and each listed worker's own workspace.
  const stopWorkspaces = useMemo(
    () => [
      folderWorkspaceKey(bot.folderWorkspaceId),
      ...new Set(
        chats.flatMap((chat) =>
          [...chat.running, ...chat.finished].flatMap((worker) =>
            worker.worktreeId ? [worker.worktreeId] : []
          )
        )
      )
    ],
    [bot.folderWorkspaceId, chats]
  )
  const stops = useBotUsageLimitStops(bot, stopWorkspaces)
  const stopIndex = useMemo(() => indexUsageLimitStops(stops), [stops])
  const [steps, setSteps] = useState(0)
  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  const input = useRef<HTMLInputElement>(null)
  const [compact, setCompact] = useState(false)
  const searchField = useMeasuredWidth(
    useCallback((width) => setCompact(width !== null && width < 220), [])
  )
  const scroller = useRef<HTMLDivElement>(null)
  const previousScroll = useRef(0)
  const changeQuery = (text: string): void => {
    if (!searching) {
      previousScroll.current = scroller.current?.scrollTop ?? 0
    }
    if (scroller.current && text.trim() && text.trim() !== query.trim()) {
      scroller.current.scrollTop = 0
    }
    setQuery(text)
  }
  // The full list must mount again before the browser can restore its scroll position.
  useLayoutEffect(() => {
    if (!searching && scroller.current) {
      scroller.current.scrollTop = previousScroll.current
    }
  }, [searching])
  const clearSearch = (): void => {
    setQuery('')
    input.current?.focus({ preventScroll: true })
  }
  const clearLabel = t('bots.search.clear', 'Clear search')
  const home = bot.chatSessionId
  // The panel's own folds, apart from the sidebar's: every chat starts folded here.
  const [workers, setWorkers] = useState<ReadonlyMap<string, { open: boolean; limit: number }>>(
    () => new Map()
  )
  const fold = (chatId: string, open: boolean, limit: number): void =>
    setWorkers((current) => new Map(current).set(chatId, { open, limit }))
  const { hostId, id: botId } = bot
  // The host narrows to the pick before its limit, so a person's matches aren't crowded out. Its own
  // pick object: `pick` is handed on below, which keeps the compiler from memoizing `ask`.
  const person = botChatPickParam(botPersonPick(entries, picked))
  const ask = useCallback<BotChatSearchAsk>(
    (text) =>
      callBotRpc<BotChatSearchResult>({ hostId }, 'bots.chats.search', {
        botId,
        query: text,
        ...(person === undefined ? {} : { person })
      }).catch((error: unknown) => {
        console.error('Failed to search bot chats:', error)
        throw error
      }),
    [hostId, botId, person]
  )
  const search = useBotChatSearch(ask, chats, query)
  const { found, older, onlyHome, noMatch, searchFailed, moreMatches, noneFromPick } =
    botChatListView(chats, { steps, query, search, pick })
  const searchLabel = own
    ? t('bots.chats.searchOwn', 'Search your chats')
    : pickName
      ? t('bots.chats.searchPerson', "Search {{name}}'s chats", { name: pickName })
      : t('bots.chats.search', 'Search chats and workers')

  // A search lists the chats it found by their own words, then the workers it found by title.
  const chatHits = found.filter((hit) => hit.matches === null)
  const workerHits = found.flatMap(({ chat, matches }) =>
    matches
      ? [...chat.running, ...chat.finished]
          .filter((worker) => matches.has(worker.key))
          .map((worker) => ({ chat, worker }))
      : []
  )
  return (
    <BotUsageLimitStopsContext.Provider value={stopIndex}>
      <div
        tabIndex={-1}
        className="@container flex min-h-0 min-w-0 flex-1 flex-col pt-2.5 outline-none"
      >
        {/* Outside the fieldset, so its settings open offline too and say what's unavailable. */}
        {offline ? (
          <div className="px-2 pb-2">
            <OfflineHeader bot={bot} />
          </div>
        ) : null}
        <div className="shrink-0 px-2.5 pb-2">
          <div ref={searchField} className="relative min-w-0">
            <span className="pointer-events-none absolute top-1/2 left-2.5 flex size-3.5 -translate-y-1/2 text-muted-foreground">
              <Search
                className={cn(
                  'size-3.5',
                  search?.pending && 'opacity-0 transition-opacity delay-200 duration-0'
                )}
              />
              {search?.pending ? (
                <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
                  <LoadingSpinner className="size-3.5" />
                </span>
              ) : null}
            </span>
            <Input
              ref={input}
              type="search"
              variant="sidebarSearch"
              className="[&::-webkit-search-cancel-button]:hidden"
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query && !isImeOwnedKeyboardEvent(event)) {
                  event.preventDefault()
                  event.stopPropagation()
                  clearSearch()
                }
              }}
              placeholder={compact ? t('common.search', 'Search') : searchLabel}
              aria-label={searchLabel}
              density="compact"
              inset="leadingIcon"
              adornment={
                entries && query ? 'shortcutStatic' : entries || query ? 'trailing' : 'none'
              }
              disabled={offline}
            />
            {query ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="muted-field-icon"
                    size="icon-xs"
                    aria-label={clearLabel}
                    className={cn(
                      'absolute top-1/2 size-5.5 -translate-y-1/2',
                      entries ? 'right-6' : 'right-0.5'
                    )}
                    onClick={clearSearch}
                  >
                    <X className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{clearLabel}</TooltipContent>
              </Tooltip>
            ) : null}
            {entries ? (
              <BotChatsPersonFilter
                entries={entries}
                pick={pick}
                onPick={(next) => {
                  if (!sameBotPersonPick(next, pick)) {
                    previousScroll.current = 0
                    if (scroller.current) {
                      scroller.current.scrollTop = 0
                    }
                    setPick(next)
                    setSteps(0)
                  }
                }}
              />
            ) : null}
          </div>
        </div>
        <div
          ref={scroller}
          className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 pt-0.5 pb-3"
        >
          <fieldset disabled={offline} aria-busy={search?.pending} className="contents">
            {!searching && chats.length === 0 && tree.state !== 'ready' ? (
              // A host still connecting has nothing to say yet: its chats are loading, not unreadable.
              tree.state === 'loading' || connecting ? (
                <BotChatsSkeleton />
              ) : (
                <ChatsReadNote retry={tree.retry} />
              )
            ) : null}
            {!searching && chats.length > 0 && tree.refreshFailed && !offline ? (
              <ChatsReadNote retry={tree.retry} />
            ) : null}
            {searching && chatHits.length > 0 ? (
              <div className={HEADING}>{t('bots.chats.title', 'Chats')}</div>
            ) : null}
            {noneFromPick && tree.state === 'ready' ? (
              <p className={NOTE}>
                {pickName
                  ? t('bots.chats.noneFromPerson', 'No chats from {{name}}.', { name: pickName })
                  : t('bots.chats.noneFromYou', 'No chats from you.')}
              </p>
            ) : null}
            {chatHits.map(({ chat }) => (
              <BotChatTreeGroup
                key={chat.chatId}
                bot={bot}
                workspaceId={workspaceId}
                chat={chat}
                hidePerson={!entries || pick.kind !== 'everyone'}
                unfolded={searching ? null : (workers.get(chat.chatId)?.open ?? false)}
                limit={workers.get(chat.chatId)?.limit}
                onFold={(open, limit) => fold(chat.chatId, open, limit)}
                loadMore={tree.loadMore}
              />
            ))}
            {workerHits.length > 0 ? (
              <>
                <div className={HEADING}>{t('bots.chats.workers', 'Workers')}</div>
                {workerHits.map(({ chat, worker }) => (
                  <BotChatTreeWorkerRow
                    key={`${chat.chatId}:${worker.key}`}
                    bot={bot}
                    worker={worker}
                    chat={chat.title || t('bots.chats.untitled', 'New chat')}
                    showChat
                  />
                ))}
              </>
            ) : null}
            {noMatch ? (
              <p className={NOTE} role="status">
                {t('bots.chats.noMatch', 'No chats or workers match.')}{' '}
                <Button variant="link" size="inlineText" onClick={clearSearch}>
                  {clearLabel}
                </Button>
              </p>
            ) : null}
            {searchFailed ? (
              <p className={NOTE}>
                {t('bots.chats.searchFailed', "Couldn't search this bot's chats.")}{' '}
                <Button variant="link" size="inlineText" onClick={search?.retry}>
                  {t('bots.chats.searchRetry', 'Try again')}
                </Button>
              </p>
            ) : null}
            {moreMatches > 0 ? (
              <p className={NOTE}>{botChatMoreMatchesNote(t, moreMatches)}</p>
            ) : null}
            {!searching &&
            !noneFromPick &&
            tree.state === 'ready' &&
            (onlyHome || chats.length === 0) ? (
              <div className={cn(NOTE, onlyHome && 'pl-8')}>
                <p>
                  {t(
                    'bots.chats.emptyHint',
                    'New chats, automation runs, and their workers will appear here.'
                  )}
                </p>
                {!onlyHome && home && !offline && !bot.paused ? (
                  <Button
                    size="xs"
                    variant="outline"
                    className="mt-2 max-w-full"
                    onClick={() => openBotSession(bot, home)}
                  >
                    <MessageSquare />
                    <span className="truncate">
                      {t('bots.items.empty.openHome', 'Open Home Chat')}
                    </span>
                  </Button>
                ) : null}
              </div>
            ) : null}
            <BotChatPaging
              more={
                older > 0
                  ? [
                      {
                        label: botChatTreeStepIsPartial(older)
                          ? t('bots.chats.olderStep', 'Show 8 more · {{count}} older', {
                              count: older
                            })
                          : t('bots.chats.older', 'Show {{count}} older', { count: older }),
                        onClick: () => setSteps(steps + 1)
                      }
                    ]
                  : []
              }
              onFewer={!searching && steps > 0 ? () => setSteps(0) : null}
              className="px-2 py-1 text-xs"
            />
          </fieldset>
        </div>
      </div>
    </BotUsageLimitStopsContext.Provider>
  )
}
