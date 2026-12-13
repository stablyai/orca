// One bot on the Bots page: its card, and under it, joined by a line, what it waits on its owner for,
// what it has running, and its items in progress. Only a bot that needs the owner or works reads its asks and work (several
// host reads each); the others draw from the sidebar's own facts.
import { useContext, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { Monitor } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useListedBotItemsNeedingOwner } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import type { BotWorkerRow } from '../../../../shared/bots/bot-activity-model'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { BotAvatar } from '../bots/BotAvatar'
import { openBotFromSidebar } from '../bots/BotRow'
import { useBotActivity } from '../bots/use-bot-activity'
import { useBotChatTree } from '../bots/use-bot-chat-tree'
import { useBotHostLabel } from '../bots/use-bot-host-label'
import { useBotNow } from '../bots/use-bot-now'
import {
  BotViewShowsDevicesContext,
  botViewSessionKey,
  useBotViewHomeOpener,
  type BotViewSelection
} from './bot-view-selection'
import { BotViewTree } from './BotViewCard'
import { botViewNeedChat, BotViewNeedCards } from './BotViewNeeds'
import { botViewItemSelection, BotViewItemWorkingCards, useBotViewItems } from './BotViewItems'
import { BotViewWorkCards, useBotViewWork } from './BotViewWork'

export type BotViewFact = {
  bot: Bot
  sortSignal: BotPreviewSignal
  status: WorktreeStatus
  paused: boolean
}

/** What each open column shows, by bot key, so the page's totals count the same cards and its
 *  Waiting order steps through the same asks. */
export type BotViewCount = {
  needs: number
  running: number
  progress: number
  /** Every item in progress, worker-shown ones included: whether a quiet bot gets a column. */
  inProgress: number
  /** The asks it can answer on the page's right, in the column's order. */
  waiting: readonly BotViewSelection[]
}
export type BotViewCounts = ReadonlyMap<string, BotViewCount>
type ReportCounts = Dispatch<SetStateAction<BotViewCounts>>

export function botViewKey(bot: Bot): string {
  return `${bot.hostId}/${bot.id}`
}

const waitingKeys = (waiting: readonly BotViewSelection[]): string =>
  waiting.map((selection) => selection.key).join('\n')

function useReportCounts(report: ReportCounts, key: string, count: BotViewCount) {
  const { needs, running, progress, inProgress, waiting } = count
  const keys = waitingKeys(waiting)
  // Read through a ref so a new array with the same asks re-reports nothing.
  const latest = useRef(waiting)
  useEffect(() => {
    latest.current = waiting
  })
  useEffect(() => {
    report((prev) => {
      const current = prev.get(key)
      if (
        current?.needs === needs &&
        current.running === running &&
        current.progress === progress &&
        current.inProgress === inProgress &&
        waitingKeys(current.waiting) === keys
      ) {
        return prev
      }
      return new Map(prev).set(key, {
        needs,
        running,
        progress,
        inProgress,
        waiting: latest.current
      })
    })
    return () =>
      report((prev) => {
        if (!prev.has(key)) {
          return prev
        }
        const next = new Map(prev)
        next.delete(key)
        return next
      })
  }, [report, key, needs, running, progress, inProgress, keys])
}

const NO_WORKERS: readonly BotWorkerRow[] = []
const NO_WAITING: readonly BotViewSelection[] = []

/** A bot with nothing running or asked can still hold items in progress (nothing moves an item on
 *  when its turn ends): read its items, as its Items tab does, and report them, so the page gives it
 *  a column instead of folding it away as quiet. */
export function useBotViewQuietProgress(bot: Bot, report: ReportCounts): void {
  const items = useBotViewItems(bot, NO_WORKERS)
  useReportCounts(report, botViewKey(bot), {
    needs: 0,
    running: 0,
    progress: items.working.length,
    inProgress: items.inProgress,
    waiting: NO_WAITING
  })
}

const STATE_DOT: Record<Exclude<BotPreviewSignal, null>, string> = {
  attention: 'bg-status-warning-text',
  working: 'bg-agent-working',
  unread: 'bg-unread'
}

export function BotViewBotCard({
  bot,
  signal,
  line
}: {
  bot: Bot
  signal: BotPreviewSignal
  line: string
}): React.JSX.Element {
  const t = useTranslate()
  const host = useBotHostLabel(bot.hostId)
  const showsDevice = useContext(BotViewShowsDevicesContext)
  const device = host ?? t('components.botView.thisComputer', 'This computer')
  const home = useBotViewHomeOpener(bot, t('components.botView.homeChat', 'Home Chat'), () =>
    openBotFromSidebar(bot, () => {})
  )
  return (
    <div
      className={cn(
        'group relative flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-card-foreground shadow-xs transition-colors hover:bg-accent/50',
        home.selected && 'bg-accent/60 ring-2 ring-ring/50'
      )}
    >
      <BotAvatar bot={bot} className={cn('size-9 rounded-lg', bot.paused && 'opacity-55')} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {/* The name is the card's one button; its box stretches over the whole card. */}
          <button
            type="button"
            aria-pressed={home.selected || undefined}
            onClick={home.open}
            className="block max-w-full truncate text-left text-sm font-semibold before:absolute before:inset-0 before:rounded-xl focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-ring"
          >
            {bot.name}
          </button>
          {showsDevice ? (
            <span
              title={t('bots.row.runsOn', 'Runs on {{host}}', { host: device })}
              className="inline-flex min-w-[26px] shrink-[4] items-center gap-1 rounded-md border border-border/70 px-1.5 py-px text-2xs text-muted-foreground"
            >
              <Monitor aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{device}</span>
            </span>
          ) : null}
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {signal ? (
            <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', STATE_DOT[signal])} />
          ) : null}
          <span className="truncate">{line}</span>
        </p>
      </div>
      <span
        aria-hidden
        className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground"
      >
        {t('components.botView.open', 'Open')}
      </span>
    </div>
  )
}

function ActiveColumn({
  fact,
  reportCounts,
  needsOnly
}: {
  fact: BotViewFact
  reportCounts: ReportCounts
  needsOnly: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { bot } = fact
  const now = useBotNow(bot)
  const activity = useBotActivity(bot)
  const { chats } = useBotChatTree(bot)
  const listedItems = useListedBotItemsNeedingOwner(bot) ?? 0
  const work = useBotViewWork(bot, activity, chats)
  const items = useBotViewItems(bot, work.workers)
  // Counts and the Waiting order take the reader's own asks; other people's stay listed, uncounted.
  const needs = now.ownNeeds.length + (items.landed ? items.needing.length : listedItems)
  const homeChat = t('components.botView.homeChat', 'Home Chat')
  const waiting: BotViewSelection[] = [
    ...now.ownNeeds.flatMap((need): BotViewSelection[] => {
      const chat = botViewNeedChat(bot, need, homeChat)
      return chat
        ? [{ kind: 'session', key: botViewSessionKey(bot, chat.sessionId), bot, ...chat }]
        : []
    }),
    ...items.needing.map((item) => botViewItemSelection(bot, item))
  ]
  useReportCounts(reportCounts, botViewKey(bot), {
    needs,
    running: work.count,
    progress: items.working.length,
    inProgress: items.inProgress,
    waiting
  })
  const parts = [
    ...(fact.sortSignal === 'unread' ? [t('components.botView.newReply', 'New reply')] : []),
    ...(needs > 0
      ? [
          t('components.botView.needCount', '{{count}} need you', {
            count: needs,
            defaultValue_one: '{{count}} needs you'
          })
        ]
      : []),
    ...(work.count > 0
      ? [t('components.botView.runningCount', '{{count}} running', { count: work.count })]
      : []),
    ...(items.working.length > 0
      ? [
          t('components.botView.inProgressCount', '{{count}} in progress', {
            count: items.working.length
          })
        ]
      : [])
  ]
  const line =
    parts.join(' · ') ||
    (fact.sortSignal === 'attention'
      ? t('components.botView.needsYou', 'Needs you')
      : t('components.botView.working', 'Working'))
  return (
    <>
      <BotViewBotCard bot={bot} signal={fact.sortSignal} line={line} />
      {now.needs.length > 0 ||
      needs > 0 ||
      (!needsOnly && (work.count > 0 || items.working.length > 0)) ? (
        <BotViewTree>
          <BotViewNeedCards bot={bot} needs={now.needs} items={items} listedItems={listedItems} />
          {needsOnly ? null : (
            <>
              <BotViewWorkCards bot={bot} work={work} itemsByWorker={items.byWorker} />
              <BotViewItemWorkingCards bot={bot} items={items.working} />
            </>
          )}
        </BotViewTree>
      ) : null}
    </>
  )
}

/** A bot with only a new reply: its card, and its items read so items in progress still surface. */
function UnreadCard({
  fact,
  reportCounts
}: {
  fact: BotViewFact
  reportCounts: ReportCounts
}): React.JSX.Element {
  const t = useTranslate()
  useBotViewQuietProgress(fact.bot, reportCounts)
  return (
    <BotViewBotCard
      bot={fact.bot}
      signal={fact.sortSignal}
      line={
        fact.sortSignal === 'unread'
          ? t('components.botView.newReply', 'New reply')
          : fact.paused
            ? t('bots.row.paused', 'Paused')
            : t('bots.row.idle', 'Idle')
      }
    />
  )
}

export function BotViewColumn({
  fact,
  reportCounts,
  active,
  needsOnly = false,
  hidden = false
}: {
  fact: BotViewFact
  reportCounts: ReportCounts
  /** It asks, works, or holds items in progress: its column reads and shows all of that. */
  active: boolean
  /** The Needs you view: its asks only, its work left out. */
  needsOnly?: boolean
  /** Filtered out, but still counted: a hidden column keeps reporting what it holds. */
  hidden?: boolean
}): React.JSX.Element {
  return (
    <section
      className={cn('w-[300px] shrink-0 flex-col', hidden ? 'hidden' : 'flex')}
      aria-label={fact.bot.name}
    >
      {active ? (
        <ActiveColumn fact={fact} reportCounts={reportCounts} needsOnly={needsOnly} />
      ) : (
        <UnreadCard fact={fact} reportCounts={reportCounts} />
      )}
    </section>
  )
}
