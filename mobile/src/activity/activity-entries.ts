// The Activity tab's list: what waits on the owner and the turns that finished, across every computer,
// built from reads Home already holds plus each asking bot's Needs you items.
import {
  botItemActivityAt,
  isBotItemSnoozed,
  type BotItem
} from '../../../src/shared/bots/items/bot-items'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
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
  /** Newest first; activity-order ranks them for the screen. */
  entries: readonly ActivityEntry[]
  /** Some computer answered, so an empty list means nothing is waiting. */
  anyLive: boolean
}

export type ActivityListOptions = {
  hostFilter: string | null
  /** Selected bot row keys; empty keeps every bot. */
  botFilter: readonly string[]
  /** Every bot row, so bot-chat agent entries can match a selected bot's key too. */
  botRows: readonly ActivityBotRow[]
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

/** Bot items and access requests leave when answered, so each one listed still waits. */
export const activityEntryNeedsYou = (entry: ActivityEntry): boolean =>
  entry.kind !== 'agent' || rowNeedsYou(entry.row)

/** What draws bold and the Unread filter keeps: every ask, and the unread updates. */
export const activityEntryUnread = (entry: ActivityEntry): boolean =>
  entry.kind !== 'agent' || rowNeedsYou(entry.row) || entry.row.unread === true

const activityBotIdentity = (hostId: string, executionHost: string, botId: string): string =>
  `${hostId}\n${executionHost}\n${botId}`

/** Both Activity filters: a bot row must match the selected computer and selected bots. */
export function activityBotMatchesFilters(
  bot: ActivityBotRow,
  hostFilter: string | null,
  botFilter: readonly string[]
): boolean {
  return (
    (hostFilter === null || bot.pairedHostId === hostFilter) &&
    (botFilter.length === 0 || botFilter.includes(bot.key))
  )
}

/** The bot identities selected by key, so agent entries from those bots stay in a bot-filtered list. */
export function activitySelectedBotIdentities(
  botRows: readonly ActivityBotRow[],
  botFilter: readonly string[]
): ReadonlySet<string> | null {
  if (botFilter.length === 0) {
    return null
  }
  const selected = new Set(botFilter)
  const identities = new Set<string>()
  for (const bot of botRows) {
    if (selected.has(bot.key)) {
      identities.add(activityBotIdentity(bot.pairedHostId, bot.executionHost, bot.bot.id))
    }
  }
  return identities
}

/** Agent entries under the host and bot filters; a bot filter drops non-bot agents and other bots' agents. */
export function activityAgentMatchesFilters(
  row: AgentListRow,
  hostFilter: string | null,
  selectedBotIdentities: ReadonlySet<string> | null
): boolean {
  if (hostFilter !== null && row.hostId !== hostFilter) {
    return false
  }
  if (selectedBotIdentities === null) {
    return true
  }
  const botId = row.entry.bot?.id
  return (
    botId !== undefined &&
    selectedBotIdentities.has(
      activityBotIdentity(row.hostId, row.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID, botId)
    )
  )
}

export function buildActivityList(
  agents: AgentListInput,
  bots: readonly ActivityBotRow[],
  itemsOf: (bot: ActivityBotRow) => readonly BotItem[] | undefined,
  options: ActivityListOptions
): ActivityList {
  const { hostFilter, botFilter, botRows, now } = options
  const entries: ActivityEntry[] = []
  let anyLive = false
  const selectedBotIdentities = activitySelectedBotIdentities(botRows, botFilter)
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
      if (!activityAgentMatchesFilters(row, hostFilter, selectedBotIdentities)) {
        continue
      }
      if (rowNeedsYou(row) || isUpdate(row)) {
        entries.push({ kind: 'agent', key: row.key, at: row.timeAt, row: asTopLevel(row) })
      }
    }
  }
  for (const bot of bots) {
    if (!activityBotMatchesFilters(bot, hostFilter, botFilter)) {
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
