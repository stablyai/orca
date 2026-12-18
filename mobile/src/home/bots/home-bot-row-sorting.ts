import { foldBotStatus, type BotRowStatus } from '../../../../src/shared/bots/bot-row-status'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { agentStatusGroup } from '../../agents/agent-list-rows'
import { agentDotState } from '../../worktree/agent-lineage/agent-row-display'
import type { HomeAgentEntry } from '../../worktree/catalog/home-worktree-info'
import type { HomeBotRow } from './home-bot-row-views'

/** The bot's own turn, folded as on its computer's Bots list: needs you, working, else available or paused. */
export function homeBotDot(
  agents: readonly HomeAgentEntry[],
  paused: boolean,
  now: number
): BotRowStatus {
  let status: WorktreeStatus = 'inactive'
  for (const { agent } of agents) {
    const group = agentStatusGroup(agentDotState(agent, now))
    if (group === 'needs-you') {
      return 'permission'
    }
    if (group === 'working') {
      status = 'working'
    }
  }
  return foldBotStatus(status, paused)
}

function homeBotRowSignalPriority(row: HomeBotRow): number {
  if (row.offline) {
    return 3
  }
  if (row.needsYou > 0 || row.dot === 'permission') {
    return 0
  }
  if (row.unread) {
    return 1
  }
  if (row.dot === 'working') {
    return 2
  }
  return 3
}

/** Needs you, unread, working, then most recent; name and key keep equal rows in place across hosts. */
export function compareHomeBotRows(a: HomeBotRow, b: HomeBotRow): number {
  return (
    homeBotRowSignalPriority(a) - homeBotRowSignalPriority(b) ||
    b.activityAt - a.activityAt ||
    a.title.localeCompare(b.title) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  )
}

/** Deduplicates bot rows across direct and relayed routes by `(bot.id, bot.folderWorkspaceId)`. */
export function dedupeHomeBotRows(rows: readonly HomeBotRow[]): HomeBotRow[] {
  const bestBotByIdentity = new Map<string, HomeBotRow>()
  const botRank = (row: HomeBotRow): [number, number, number, number] => [
    row.offline ? 0 : 1,
    row.executionHost === LOCAL_EXECUTION_HOST_ID ? 1 : 0,
    row.needsYou,
    row.activityAt
  ]
  const better = (next: HomeBotRow, current: HomeBotRow): boolean => {
    const a = botRank(next)
    const b = botRank(current)
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        return a[i]! > b[i]!
      }
    }
    return false
  }
  for (const row of rows) {
    if (row.kind !== 'bot') {
      continue
    }
    const idKey = `${row.bot.id}\0${row.bot.folderWorkspaceId}`
    const existing = bestBotByIdentity.get(idKey)
    if (!existing || better(row, existing)) {
      bestBotByIdentity.set(idKey, row)
    }
  }
  return rows.filter(
    (row) =>
      row.kind !== 'bot' ||
      bestBotByIdentity.get(`${row.bot.id}\0${row.bot.folderWorkspaceId}`) === row
  )
}

export function homeBotActivityAt(
  lineAt: number | null,
  lastChatActivityAt: number | undefined,
  createdAt: unknown,
  agentTimes: readonly number[]
): number {
  return Math.max(
    lineAt ?? 0,
    lastChatActivityAt ?? 0,
    typeof createdAt === 'number' ? createdAt : 0,
    ...agentTimes
  )
}
