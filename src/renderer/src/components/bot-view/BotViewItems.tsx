// A bot's items on the Bots page: those that need the owner, each with its question, and those in
// progress. An item a running worker reports to rides on that worker's card instead of its own.
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import type { Bot } from '../../../../shared/bot-types'
import type { BotWorkerRow } from '../../../../shared/bots/bot-activity-model'
import {
  botItemGroupOf,
  botItemsByDispatch,
  botItemStaleDays
} from '../../../../shared/bots/bot-item-groups'
import { formatBotItemNumber, type BotItem } from '../../../../shared/bots/bot-items'
import { openBotFromSidebar } from '../bots/BotRow'
import { openBotItem } from '../bots/items/bot-item-open'
import { useBotItems } from '../bots/items/use-bot-items'
import { BotViewBranch, BotViewCard } from './BotViewCard'
import { botViewItemKey, useBotViewSelect, type BotViewSelection } from './bot-view-selection'

export type BotViewItems = {
  /** False until the bot's items read lands; its host's Needs you count stands in meanwhile. */
  landed: boolean
  needing: BotItem[]
  working: BotItem[]
  /** Every item in progress, those a running worker shows included: what lifts a quiet bot into a
   *  column. One count whoever's workers the page lists, so a lifted bot never drops back. */
  inProgress: number
  /** The item each running worker reports to, by the worker row's key. */
  byWorker: ReadonlyMap<string, BotItem>
}

export function useBotViewItems(bot: Bot, workers: readonly BotWorkerRow[]): BotViewItems {
  const { read, landed } = useBotItems(bot)
  // Snoozes and staleness move on a clock; a minute is fine-grained enough for both.
  const now = useNow(60_000)
  const items = read?.items ?? []
  const staleDays = botItemStaleDays(bot.itemsStale)
  const byDispatch = botItemsByDispatch(items)
  const byWorker = new Map<string, BotItem>()
  for (const worker of workers) {
    const item = byDispatch.get(worker.dispatchId)
    if (item) {
      byWorker.set(worker.key, item)
    }
  }
  const onWorkers = new Set([...byWorker.values()].map((item) => item.uid))
  return {
    // A kept list from before can be stale or empty; only a read that landed this session counts.
    landed: landed && read !== null,
    needing: items.filter((item) => botItemGroupOf(item, staleDays, now) === 'needs_you'),
    working: items.filter(
      (item) => botItemGroupOf(item, staleDays, now) === 'working' && !onWorkers.has(item.uid)
    ),
    inProgress: items.filter((item) => botItemGroupOf(item, staleDays, now) === 'working').length,
    byWorker
  }
}

/** Opens the bot's home with the item shown in its Items panel. */
export function openBotViewItem(bot: Bot, item: BotItem): void {
  openBotFromSidebar(bot, () => openBotItem(bot, item.uid, item.owner.botId))
}

export function botViewItemSelection(bot: Bot, item: BotItem): BotViewSelection {
  return {
    kind: 'item',
    key: botViewItemKey(bot, item.uid),
    bot,
    uid: item.uid,
    ownerBotId: item.owner.botId,
    title: item.title
  }
}

/** Selects the item into the page's right panel, or opens it in the bot outside the page. */
function useItemOpener(bot: Bot): {
  open: (item: BotItem) => void
  selected: (item: BotItem) => boolean
} {
  const select = useBotViewSelect()
  return {
    open: (item) =>
      select ? select.select(botViewItemSelection(bot, item)) : openBotViewItem(bot, item),
    selected: (item) => select?.selectedKey === botViewItemKey(bot, item.uid)
  }
}

function itemQuestion(item: BotItem): string | null {
  const question = item.question
  if (!question) {
    return null
  }
  const decision = question.decisions?.[0]
  if (decision) {
    const replies = decision.replies.map((reply) => reply.label).join(' · ')
    return replies ? `${decision.question} — ${replies}` : decision.question
  }
  return question.gist ?? question.text.split('\n')[0] ?? null
}

export function BotViewItemNeedCards({
  bot,
  items
}: {
  bot: Bot
  items: readonly BotItem[]
}): React.JSX.Element {
  const t = useTranslate()
  const opener = useItemOpener(bot)
  return (
    <>
      {items.map((item) => (
        <BotViewBranch key={item.uid}>
          <BotViewCard
            tone="needs"
            label={t('components.botView.needsYou', 'Needs you')}
            title={item.title}
            detail={itemQuestion(item)}
            meta={<span className="font-mono">{formatBotItemNumber(item.number)}</span>}
            openLabel={t('components.botView.open', 'Open')}
            onOpen={() => opener.open(item)}
            selected={opener.selected(item)}
          />
        </BotViewBranch>
      ))}
    </>
  )
}

export function BotViewItemWorkingCards({
  bot,
  items
}: {
  bot: Bot
  items: readonly BotItem[]
}): React.JSX.Element {
  const t = useTranslate()
  const opener = useItemOpener(bot)
  return (
    <>
      {items.map((item) => (
        <BotViewBranch key={item.uid}>
          <BotViewCard
            tone="progress"
            label={t('components.botView.inProgress', 'In progress')}
            title={item.title}
            meta={<span className="font-mono">{formatBotItemNumber(item.number)}</span>}
            openLabel={t('components.botView.open', 'Open')}
            onOpen={() => opener.open(item)}
            selected={opener.selected(item)}
          />
        </BotViewBranch>
      ))}
    </>
  )
}
