// A bot page's Chats tab: search (with a person filter on a shared bot) on top, then every chat as one folded row, its workers behind a chevron.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown, useBotHostOffline } from '@/lib/bot-host-views'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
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
import { canSelectClosedBotChat, useDeleteClosedBotChats } from './use-delete-closed-bot-chats'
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

const NOTE = 'px-2 pt-1 text-2xs text-muted-foreground'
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
    <p className={NOTE}>
      {t('bots.chats.readFailed', "Couldn't read this bot's chats.")}{' '}
      <Button variant="link" size="inlineText" onClick={retry}>
        {t('bots.chats.searchRetry', 'Try again')}
      </Button>
    </p>
  )
}

export default function BotChatsPanel(): React.JSX.Element | null {
  const workspaceId = useAppStore((s) => s.activeWorktreeId)
  const bot = useBotForWorkspace(workspaceId)
  return bot ? (
    <BotChatsTab
      key={JSON.stringify([bot.hostId, bot.id])}
      bot={bot}
      workspaceId={workspaceId ?? undefined}
    />
  ) : null
}

export function BotChatsTab({
  bot,
  workspaceId
}: {
  bot: Bot
  workspaceId?: string
}): React.JSX.Element {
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
  // The panel's own folds, apart from the sidebar's: every chat starts folded here.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  const fold = (chatId: string, open: boolean): void =>
    setUnfolded((current) => {
      const next = new Set(current)
      if (open) {
        next.add(chatId)
      } else {
        next.delete(chatId)
      }
      return next
    })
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

  const searching = query.trim() !== ''
  // A search lists the chats it found by their own words, then the workers it found by title.
  const chatHits = found.filter((hit) => hit.matches === null)
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null)
  const bulk = useDeleteClosedBotChats(bot)
  const bulkAllowed = bulk.available && !bot.shareViewer && !offline
  const eligible = bulkAllowed
    ? chatHits.map(({ chat }) => chat).filter(canSelectClosedBotChat)
    : []
  const selectedChats = eligible.filter((chat) => selected?.has(chat.chatId))
  const toggleSelected = (chatId: string, checked: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(chatId)
      } else {
        next.delete(chatId)
      }
      return next
    })
  }
  const deleteSelected = async (): Promise<void> => {
    if (search?.pending) {
      return
    }
    const deleted = await bulk.remove(selectedChats)
    if (deleted === null) {
      return
    }
    if (deleted.length > 0) {
      setSelected((current) => {
        if (!current) {
          return null
        }
        const next = new Set(current)
        deleted.forEach((chatId) => next.delete(chatId))
        return next.size > 0 ? next : null
      })
    }
    tree.retry()
    search?.retry()
  }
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
        className="@container scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-2.5 pb-3 outline-none"
      >
        {/* Outside the fieldset, so its settings open offline too and say what's unavailable. */}
        {offline ? <OfflineHeader bot={bot} /> : null}
        <div className="relative px-0.5 pb-2">
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => {
                setSelected(null)
                setQuery(event.target.value)
              }}
              placeholder={searchLabel}
              aria-label={searchLabel}
              density="compact"
              inset="leadingIcon"
              adornment={entries ? 'trailing' : 'none'}
              disabled={offline || bulk.busy}
            />
            {entries ? (
              <BotChatsPersonFilter
                entries={entries}
                pick={pick}
                onPick={(next) => {
                  setSelected(null)
                  setPick(next)
                  setSteps(0)
                }}
              />
            ) : null}
          </div>
        </div>
        <fieldset disabled={offline || bulk.busy} className="contents">
          {bulkAllowed && (selected || eligible.length > 0) ? (
            <div className="flex flex-wrap items-center gap-1 px-0.5 pb-2">
              {selected ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
                    {t('bots.chats.bulkCancel', 'Cancel selection')}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={selectedChats.length === 0 || search?.pending}
                    onClick={() => void deleteSelected()}
                  >
                    {t('bots.chats.bulkDelete', 'Delete selected')}
                  </Button>
                  <span className="text-xs text-muted-foreground" role="status">
                    {t('bots.chats.bulkCount', 'Selected: {{count}}', {
                      count: selectedChats.length
                    })}
                  </span>
                </>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  {t('bots.chats.bulkSelect', 'Select closed chats')}
                </Button>
              )}
            </div>
          ) : null}
          {chats.length === 0 && tree.state !== 'ready' ? (
            // A host still connecting has nothing to say yet: its chats are loading, not unreadable.
            tree.state === 'loading' || connecting ? (
              <BotChatsSkeleton />
            ) : (
              <ChatsReadNote retry={tree.retry} />
            )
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
            <div key={chat.chatId} className="flex min-w-0 items-start gap-1">
              {bulkAllowed && selected && canSelectClosedBotChat(chat) ? (
                <Checkbox
                  className="mt-2.5 ml-2 shrink-0"
                  checked={selected.has(chat.chatId)}
                  onCheckedChange={(checked) => toggleSelected(chat.chatId, checked === true)}
                  aria-label={t('bots.chats.bulkSelectChat', 'Select {{title}}', {
                    title: chat.title || t('bots.chats.untitled', 'New chat')
                  })}
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <BotChatTreeGroup
                  bot={bot}
                  workspaceId={workspaceId}
                  chat={chat}
                  hidePerson={!entries || pick.kind !== 'everyone'}
                  unfolded={searching ? null : unfolded.has(chat.chatId)}
                  onFold={(open) => fold(chat.chatId, open)}
                  loadMore={tree.loadMore}
                />
              </div>
            </div>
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
            <p className={NOTE}>{t('bots.chats.noMatch', 'No chats or workers match.')}</p>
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
          {onlyHome ? (
            <p className={NOTE}>
              {t(
                'bots.chats.empty',
                'Side chats, Slack and Linear threads and automation runs show up here, each with the workers it starts.'
              )}
            </p>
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
            onFewer={steps > 0 ? () => setSteps(0) : null}
            className="px-2 py-1 text-xs"
          />
        </fieldset>
      </div>
    </BotUsageLimitStopsContext.Provider>
  )
}
