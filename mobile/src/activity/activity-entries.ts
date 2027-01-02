// The Activity tab's list: asks, finished turns and optionally working sessions across computers,
// built from reads Home already holds plus each asking bot's Needs you items.
import { botItemActivityAt, isBotItemSnoozed, type BotItem } from '#shared/bots/items/bot-items'
import type { ConnectorAccessRequest } from '#shared/connector-bot-access-contract'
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

type ActivityList = {
  /** Newest first; activity-order ranks them for the screen. */
  entries: readonly ActivityEntry[]
  /** Some computer answered, so an empty list means nothing is waiting. */
  anyLive: boolean
}

type ActivityListOptions = {
  hostFilter: string | null
  includeWorking?: boolean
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

const newestFirst = (a: ActivityEntry, b: ActivityEntry): number =>
  b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** Only top-level sessions produce updates. Workers can still appear when they need you. */
function isUpdate(row: AgentListRow, includeWorking: boolean): boolean {
  // Clearing a coordinator temporarily promotes its workers to roots in the Agents list.
  const verdict = listedAgentVerdict(row.entry.agent)
  if (
    !verdict ||
    verdict.childOf ||
    verdict.foldedChild ||
    row.depth > 0 ||
    row.place === 'snoozed'
  ) {
    return false
  }
  const group = agentStatusGroup(row.dotState)
  if (group === 'working') {
    return includeWorking
  }
  return group === 'failed' || (group === 'done' && !row.entry.bot)
}

/** Bot items and access requests leave when answered, so each one listed still waits. */
export const activityEntryNeedsYou = (entry: ActivityEntry): boolean =>
  entry.kind !== 'agent' || rowNeedsYou(entry.row)

/** What draws bold and the Unread filter keeps: every ask, and the unread updates. */
export const activityEntryUnread = (entry: ActivityEntry): boolean =>
  entry.kind !== 'agent' || rowNeedsYou(entry.row) || entry.row.unread === true

export function buildActivityList(
  agents: AgentListInput,
  bots: readonly ActivityBotRow[],
  itemsOf: (bot: ActivityBotRow) => readonly BotItem[] | undefined,
  options: ActivityListOptions
): ActivityList {
  const { hostFilter, includeWorking = false, now } = options
  const entries: ActivityEntry[] = []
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
      if (rowNeedsYou(row) || isUpdate(row, includeWorking)) {
        entries.push({ kind: 'agent', key: row.key, at: row.timeAt, row: asTopLevel(row) })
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
      entries.push({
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
      entries.push({
        kind: 'access',
        key: `${bot.key}\naccess:${request.requestId}`,
        at: request.createdAt,
        bot,
        request
      })
    }
  }
  return { entries: entries.sort(newestFirst), anyLive }
}
