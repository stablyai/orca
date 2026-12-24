import {
  AGENT_STATUS_STALE_AFTER_MS,
  agentStatusEvidenceObservedAt
} from '../../../../src/shared/agent-status/contracts/agent-status-freshness'
import type { BotGroup } from '../../../../src/shared/bots/bot-group'
import type { BotListWait } from '../../../../src/shared/bots/bot-list-waits'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import type { BotComputerAnswer } from '../../bots/bot-link-host-reads'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import type { Translate } from '../../i18n/mobile-i18n'
import type { HomeAgentEntry, HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { HomeBotOwnWork } from './home-bot-own-work-query'
import {
  botRow,
  groupRow,
  homeAgentsKey,
  NO_ACCESS_REQUESTS,
  NO_AGENTS,
  ownAgentsByPane,
  workersByHome,
  type HomeBotRow,
  type Place
} from './home-bot-row-views'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const WAIT_WEEK_WINDOW_MS = 6 * DAY_MS

/** Earliest timestamp `> now` at which `botWaitTimeFormat(by, now)` changes its date granularity. */
function nextWaitFormatChangeAt(by: number, now: number): number {
  const date = new Date(by)
  const current = new Date(now)
  if (date.toDateString() === current.toDateString()) {
    return by
  }
  const nextMidnight = new Date(
    current.getFullYear(),
    current.getMonth(),
    current.getDate() + 1
  ).getTime()
  const enterWeekWindow = by - now >= WAIT_WEEK_WINDOW_MS ? by - WAIT_WEEK_WINDOW_MS + 1 : Infinity
  return Math.min(nextMidnight > now ? nextMidnight : now + 1, enterWeekWindow)
}

/** Earliest timestamp `> now` at which `formatTimeAgo(ts, now, t)` produces a different label. */
export function nextTimeAgoChangeAt(ts: number, now: number): number {
  const delta = now - ts
  if (delta < MINUTE_MS) {
    return ts + MINUTE_MS
  }
  if (delta < HOUR_MS) {
    return ts + (Math.floor(delta / MINUTE_MS) + 1) * MINUTE_MS
  }
  if (delta < DAY_MS) {
    return ts + (Math.floor(delta / HOUR_MS) + 1) * HOUR_MS
  }
  return ts + (Math.floor(delta / DAY_MS) + 1) * DAY_MS
}

/** Earliest timestamp `> now` at which any row in `rows[from..]` with an `age` label changes age. */
export function nextRowsAgeChangeAt(
  rows: readonly HomeBotRow[],
  from: number,
  now: number
): number {
  let next = Infinity
  for (let i = from; i < rows.length; i += 1) {
    const row = rows[i]!
    if (row.age !== null) {
      next = Math.min(next, nextTimeAgoChangeAt(row.activityAt, now))
    }
  }
  return next
}

/** Earliest timestamp `> now` at which a bot's home agents can decay past freshness. */
function nextBotAgentsTimeChangeAt(agents: readonly HomeAgentEntry[], now: number): number {
  let next = Infinity
  for (const { agent } of agents) {
    if (
      agent.state !== 'done' &&
      agent.restoredUnconfirmed !== true &&
      agent.structuredHostOwned !== true
    ) {
      const staleAt = agentStatusEvidenceObservedAt(agent) + AGENT_STATUS_STALE_AFTER_MS + 1
      if (staleAt > now) {
        next = Math.min(next, staleAt)
      }
    }
  }
  return next
}

/** Earliest timestamp `> now` at which one live bot row could change solely from time passing. */
function nextBotRowTimeChangeAt(
  row: HomeBotRow,
  agents: readonly HomeAgentEntry[],
  waits: readonly BotListWait[] | undefined,
  now: number
): number {
  let next = Infinity
  if (row.kind !== 'bot') {
    return next
  }
  if (row.line?.kind === 'activity' && row.line.at !== null) {
    next = Math.min(next, nextTimeAgoChangeAt(row.line.at, now))
  } else if (
    row.line?.kind === 'wait' &&
    row.line.more === 0 &&
    row.line.wait.by !== undefined &&
    row.line.wait.by > now
  ) {
    next = Math.min(next, nextWaitFormatChangeAt(row.line.wait.by, now))
  }
  if (waits) {
    for (const wait of waits) {
      if (wait.by !== undefined && wait.by > now) {
        next = Math.min(next, wait.by)
      }
    }
  }
  if (agents.length > 0) {
    next = Math.min(next, nextBotAgentsTimeChangeAt(agents, now))
  }
  return next
}

/** Pre-buckets unexpired access requests by bot id and returns their earliest expiry. */
function bucketActiveAccessRequests(
  requests: readonly ConnectorAccessRequest[] | undefined,
  now: number
): { byBotId: Map<string, ConnectorAccessRequest[]> | null; nextExpiryAt: number } {
  if (!requests || requests.length === 0) {
    return { byBotId: null, nextExpiryAt: Infinity }
  }
  let byBotId: Map<string, ConnectorAccessRequest[]> | null = null
  let nextExpiryAt = Infinity
  for (const request of requests) {
    if (request.expiresAt > now) {
      nextExpiryAt = Math.min(nextExpiryAt, request.expiresAt)
      byBotId ??= new Map()
      const list = byBotId.get(request.botId)
      if (list) {
        list.push(request)
      } else {
        byBotId.set(request.botId, [request])
      }
    }
  }
  return { byBotId, nextExpiryAt }
}

/** Builds a live computer's bot and room rows while tracking their earliest time-based change. */
export function liveComputerRows(args: {
  place: Place
  answer: Extract<BotComputerAnswer['answer'], { kind: 'bots' }>
  own: boolean
  installationId?: string
  groups: readonly BotGroup[]
  groupBots: readonly PhoneBot[]
  homes: ReadonlyMap<string, readonly HomeAgentEntry[]>
  worktreeInfo: HostWorktreeInfo | undefined
  accessRequests: readonly ConnectorAccessRequest[] | undefined
  ownWork: HomeBotOwnWork | undefined
  now: number
  t: Translate
}): { rows: HomeBotRow[]; nextTimeChangeAt: number } {
  const { place, answer, own, groups, groupBots, homes, ownWork, now, t } = args
  const workersOf = workersByHome(
    args.worktreeInfo,
    {
      installationId: args.installationId,
      executionHost: place.executionHost
    },
    answer.bots.length
  )
  const access = bucketActiveAccessRequests(args.accessRequests, now)
  let nextTimeChangeAt = access.nextExpiryAt
  const rows: HomeBotRow[] = []
  for (const bot of answer.bots) {
    const home = botHomeWorktreeId(bot)
    const botAgents = homes.get(homeAgentsKey(place.executionHost, home)) ?? NO_AGENTS
    const row = botRow(
      place,
      answer,
      bot,
      botAgents,
      now,
      {
        workers: workersOf?.(home, bot, ownWork?.othersWork?.[bot.id]),
        access: access.byBotId?.get(bot.id) ?? NO_ACCESS_REQUESTS,
        ...(ownWork
          ? {
              own: {
                chats: ownWork.chats[bot.id],
                others: ownWork.othersWork?.[bot.id],
                lastChatActivityAt: ownWork.lastChatActivityAt?.[bot.id]
              }
            }
          : {})
      },
      t
    )
    rows.push(row)
    nextTimeChangeAt = Math.min(
      nextTimeChangeAt,
      nextBotRowTimeChangeAt(row, botAgents, answer.waits[bot.id], now)
    )
  }
  if (groups.length > 0) {
    const byPane = own ? ownAgentsByPane(homes) : null
    // A member's finished reply marks the room's hidden home unread, as on the computer's list.
    const unread = own ? new Set(args.worktreeInfo?.unreadWorktreeIds ?? []) : null
    const groupsStart = rows.length
    for (const group of groups) {
      rows.push(
        groupRow(
          place,
          group,
          groupBots,
          (paneKey) => byPane?.get(paneKey),
          unread?.has(botHomeWorktreeId(group)) ?? false,
          now,
          t
        )
      )
    }
    nextTimeChangeAt = Math.min(nextTimeChangeAt, nextRowsAgeChangeAt(rows, groupsStart, now))
  }
  return { rows, nextTimeChangeAt }
}
