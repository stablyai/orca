// The items `bots.tree` lists beside chats and workers, and the workers only an item still reaches.
import {
  BOT_ITEM_LIMITS,
  BOT_ITEM_OPEN_STATUSES,
  BOT_ITEM_STATUSES,
  type BotItem,
  type BotItemPullRequest
} from '../../shared/bots/bot-items'
import type {
  BotTreeChat,
  BotTreeItem,
  BotTreeProblem,
  BotTreePullRequest
} from '../../shared/bots/bot-tree'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { lineageAncestors } from './bot-item-dispatch-facts'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemListQuery } from './bot-items-reads'
import {
  linksById,
  toDispatch,
  type BotFacts,
  type BotTreeDispatch,
  type Db
} from './bot-tree-facts'

function pullRequest(pr: BotItemPullRequest | null): BotTreePullRequest[] {
  return pr?.shown ? [{ number: pr.number, url: pr.url, state: pr.state }] : []
}

export function uniquePrs(prs: readonly BotTreePullRequest[]): BotTreePullRequest[] {
  const linked = new Set(prs.flatMap((pr) => (pr.url ? [pr.number] : [])))
  // By URL, as repositories reuse numbers. A workspace's bare number yields to a URL with it.
  return [
    ...new Map(
      prs.filter((pr) => pr.url || !linked.has(pr.number)).map((pr) => [pr.url ?? pr.number, pr])
    ).values()
  ]
}

async function listItems(
  runtime: OrcaRuntimeService,
  query: Omit<BotItemListQuery, 'limit' | 'cursor' | 'skipCounts'>
): Promise<BotItemRecord[]> {
  const records: BotItemRecord[] = []
  let cursor: BotItemListQuery['cursor']
  for (;;) {
    const page = await runtime.botItems
      .store()
      .list({ ...query, skipCounts: true, limit: BOT_ITEM_LIMITS.listPageMax, cursor })
    records.push(...page.items)
    const last = page.items.at(-1)
    if (page.items.length < BOT_ITEM_LIMITS.listPageMax || !last) {
      return records
    }
    cursor = { at: last.lastActivityAt, number: last.number }
  }
}

/** The bot's open items (every one with `every`), and closed ones linking one of its workers. */
export async function readBotTreeItems(
  runtime: OrcaRuntimeService,
  botId: string,
  dispatchRefs: readonly string[],
  every: boolean,
  scope: Pick<BotItemListQuery, 'actsForAccounts'>
): Promise<BotItem[]> {
  const query = { botId, ...scope }
  const records = await listItems(runtime, {
    ...query,
    statuses: every ? BOT_ITEM_STATUSES : BOT_ITEM_OPEN_STATUSES
  })
  if (!every && dispatchRefs.length > 0) {
    const known = new Set(records.map((record) => record.uid))
    const uids = (await runtime.botItems.store().itemsLinking('dispatch', dispatchRefs)).filter(
      (uid) => !known.has(uid)
    )
    if (uids.length > 0) {
      records.push(...(await listItems(runtime, { ...query, uids, statuses: BOT_ITEM_STATUSES })))
    }
  }
  return runtime.botItems.views(records, true)
}

/** Workers an item links that no chat of the bot reaches any more, as when their chat was deleted. */
export function itemOnlyDispatches(
  db: Db,
  facts: BotFacts,
  items: readonly BotItem[]
): BotTreeDispatch[] {
  const placed = new Set(facts.dispatches.map((dispatch) => dispatch.id))
  // The whole follow-up chain, so the worker keeps its earlier Dispatch ids and first chat.
  const refs = items.flatMap((item) =>
    item.links.flatMap((link) =>
      link.kind === 'dispatch' ? lineageAncestors(db, link.latest ?? link.ref) : []
    )
  )
  const missing = [...new Set(refs)].filter((id) => !placed.has(id))
  const links = linksById(db, missing)
  return missing.flatMap((id) => {
    const link = links.get(id)
    if (!link) {
      return []
    }
    const dispatch = toDispatch(db, facts.bot.id, facts.rootOf, id, link)
    return [{ ...dispatch, chatId: dispatch.creatorSessionId }]
  })
}

/** Each item as the tree shows it, with every Dispatch its links reach. */
export function botTreeItems(
  db: Db,
  views: readonly BotItem[],
  chats: ReadonlyMap<string, BotTreeChat>,
  rootOf: (sessionId: string) => string
): { item: BotTreeItem; linkedDispatchIds: ReadonlySet<string> }[] {
  const rootDispatch = (id: string) => lineageAncestors(db, id).at(-1) ?? id
  return views.map((view) => {
    const dispatchLinks = view.links.flatMap((link) => (link.kind === 'dispatch' ? [link] : []))
    const chatId = view.chat.id ? rootOf(view.chat.id) : view.chat.id
    const problems: BotTreeProblem[] = [
      ...(view.chat.gone || (chatId && !chats.has(chatId))
        ? (['origin-chat-missing'] as const)
        : []),
      ...(dispatchLinks.some((link) => link.state === 'missing')
        ? (['item-link-broken'] as const)
        : [])
    ]
    const item: BotTreeItem = {
      id: `item:${view.number}`,
      number: view.number,
      title: view.title,
      status: view.status,
      chatId,
      prs: uniquePrs(
        view.links.flatMap((link) =>
          link.kind === 'pr' || link.kind === 'dispatch' ? pullRequest(link.pr) : []
        )
      ),
      dispatchIds: dispatchLinks.map((link) => link.latest ?? link.ref),
      problems
    }
    const linkedDispatchIds = new Set(
      dispatchLinks.flatMap((link) => [rootDispatch(link.ref), link.ref, link.latest ?? link.ref])
    )
    return { item, linkedDispatchIds }
  })
}
