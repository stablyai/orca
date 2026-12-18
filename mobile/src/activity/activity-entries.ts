// The Activity tab's list: what waits on the owner and the turns that finished, across every computer,
// built from reads Home already holds plus each asking bot's Needs you items.
import {
  botItemActivityAt,
  isBotItemSnoozed,
  type BotItem
} from '../../../src/shared/bots/bot-items'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import {
  agentStatusGroup,
  asTopLevel,
  everyRow,
  hostAgents,
  listedAgentVerdict,
  rowNeedsYou,
  type AgentListInput,
  type AgentListRow
} from '../agents/agent-list-rows'
import type { HomeBotRow } from '../home/bots/home-bot-rows'

export type ActivityBotRow = Extract<HomeBotRow, { kind: 'bot' }>

export type ActivityEntry =
  | { kind: 'agent'; key: string; at: number; row: AgentListRow }
  | { kind: 'item'; key: string; at: number; bot: ActivityBotRow; item: BotItem }
  | {
      kind: 'access'
      key: string
      at: number
      bot: ActivityBotRow
      request: ConnectorAccessRequest
    }

export type ActivityList = {
  needsYou: readonly ActivityEntry[]
  updates: readonly ActivityEntry[]
  /** What the Unread filter shows: every ask, and the unread updates. */
  unreadCount: number
  /** Some computer answered, so an empty list means nothing is waiting. */
  anyLive: boolean
}

export type ActivityListOptions = {
  hostFilter: string | null
  unreadOnly: boolean
  now: number
}

/** Bots on a live computer that have items or people waiting: the only bots whose items are read. */
export function activityAskingBots(rows: readonly HomeBotRow[]): ActivityBotRow[] {
  return rows.filter(
    (row): row is ActivityBotRow =>
      row.kind === 'bot' &&
      !row.offline &&
      ((row.itemsNeedingYou ?? 0) > 0 || (row.accessRequests?.length ?? 0) > 0)
  )
}

/** The tab's badge from Home's counts alone, so it shows before the tab's own item reads. */
export function activityNeedsYouCount(
  agentsNeedingYou: readonly AgentListRow[],
  botRows: readonly HomeBotRow[]
): number {
  return activityAskingBots(botRows).reduce(
    (sum, row) => sum + (row.itemsNeedingYou ?? 0) + (row.accessRequests?.length ?? 0),
    agentsNeedingYou.length
  )
}

const newestFirst = (a: ActivityEntry, b: ActivityEntry): number =>
  b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** A finished turn the desktop lists: done or failed, never a worker's, and a bot's own only if it failed. */
function isUpdate(row: AgentListRow): boolean {
  // Clearing a coordinator temporarily promotes its workers to roots in the Agents list.
  const verdict = listedAgentVerdict(row.entry.agent)
  if (!verdict || verdict.childOf || verdict.foldedChild || row.depth > 0) {
    return false
  }
  const group = agentStatusGroup(row.dotState)
  return group === 'failed' || (group === 'done' && !row.entry.bot)
}

const isUnread = (row: AgentListRow): boolean => row.unread === true || row.hostUnread === true

export function buildActivityList(
  agents: AgentListInput,
  bots: readonly ActivityBotRow[],
  itemsOf: (bot: ActivityBotRow) => readonly BotItem[] | undefined,
  options: ActivityListOptions
): ActivityList {
  const { hostFilter, unreadOnly, now } = options
  const needsYou: ActivityEntry[] = []
  const updates: ActivityEntry[] = []
  let anyLive = false
  for (const host of agents.hosts) {
    if (hostFilter !== null && host.id !== hostFilter) {
      continue
    }
    const read = hostAgents(agents, host.id)
    if (!read.live) {
      continue
    }
    anyLive = true
    for (const row of everyRow(read.roots)) {
      if (rowNeedsYou(row)) {
        needsYou.push({ kind: 'agent', key: row.key, at: row.timeAt, row: asTopLevel(row) })
      } else if (isUpdate(row) && (!unreadOnly || isUnread(row))) {
        updates.push({ kind: 'agent', key: row.key, at: row.timeAt, row: asTopLevel(row) })
      }
    }
  }
  for (const bot of bots) {
    if (hostFilter !== null && bot.pairedHostId !== hostFilter) {
      continue
    }
    for (const item of itemsOf(bot) ?? []) {
      if (isBotItemSnoozed(item, now)) {
        continue
      }
      needsYou.push({
        kind: 'item',
        key: `${bot.key}\nitem:${item.uid}`,
        at: botItemActivityAt(item, now),
        bot,
        item
      })
    }
    for (const request of bot.accessRequests ?? []) {
      if (request.expiresAt <= now) {
        continue
      }
      needsYou.push({
        kind: 'access',
        key: `${bot.key}\naccess:${request.requestId}`,
        at: request.createdAt,
        bot,
        request
      })
    }
  }
  needsYou.sort(newestFirst)
  updates.sort(newestFirst)
  const unreadUpdates = unreadOnly
    ? updates.length
    : updates.filter((entry) => entry.kind === 'agent' && isUnread(entry.row)).length
  return { needsYou, updates, unreadCount: needsYou.length + unreadUpdates, anyLive }
}
