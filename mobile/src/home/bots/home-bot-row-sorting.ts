import type { BotOthersWork } from '../../../../src/shared/bots/bot-others-work'
import { foldBotStatus, type BotRowStatus } from '../../../../src/shared/bots/bot-row-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { agentStatusGroup } from '../../agents/agent-list-rows'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { hostBotWorkerCounts, lazyHostBotLineage } from '../../bots/host-bot-worker-lines'
import { agentDotState } from '../../worktree/agent-lineage/agent-row-display'
import type { HomeAgentEntry, HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { resolveWorktreeHostId } from '../../worktree/row-presentation/worktree-host-context-labels'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HomeBotRow } from './home-bot-row-views'

const NO_REPO_HOSTS: ReadonlyMap<string, ExecutionHostId> = new Map()

/** One computer's bots' own workers' counts by home worktree id (local or relayed), from Home's worktree read. */
export function workersByHome(
  info: HostWorktreeInfo | undefined,
  computer?: { installationId?: string; executionHost?: ExecutionHostId } | string,
  botCount = 1
) {
  const ownInstallationId = typeof computer === 'string' ? computer : computer?.installationId
  const executionHost =
    typeof computer === 'string'
      ? LOCAL_EXECUTION_HOST_ID
      : (computer?.executionHost ?? LOCAL_EXECUTION_HOST_ID)
  const hostOf = (row: Worktree) => resolveWorktreeHostId(row, NO_REPO_HOSTS)
  const relayedRows =
    executionHost === LOCAL_EXECUTION_HOST_ID
      ? []
      : (info?.wslWorkspaces?.find((entry) => entry.hostId === executionHost)?.rows ?? [])
  const catalogRows = (info?.rows ?? []).filter((row) => hostOf(row) === executionHost)
  const rows = relayedRows.length > 0 ? [...catalogRows, ...relayedRows] : catalogRows
  const homes = new Map(
    rows.flatMap((row) => (hostOf(row) === executionHost ? [[row.worktreeId, row]] : []))
  )
  const execution = parseExecutionHostId(executionHost)
  const stores =
    ownInstallationId && executionHost === LOCAL_EXECUTION_HOST_ID
      ? { ownInstallationId, servers: [] }
      : ownInstallationId && execution?.kind === 'runtime'
        ? {
            ownInstallationId: '',
            servers: [{ hostId: execution.id, installationId: ownInstallationId }]
          }
        : undefined
  const lineageOf = lazyHostBotLineage(
    rows,
    stores,
    hostOf,
    new Map(
      executionHost === LOCAL_EXECUTION_HOST_ID
        ? [[LOCAL_EXECUTION_HOST_ID, info?.workspaceLineage ?? {}]]
        : []
    ),
    botCount
  )
  return (homeWorktreeId: string, bot: PhoneBot, others?: BotOthersWork) => {
    const home = homes.get(homeWorktreeId)
    return home && hostBotWorkerCounts(home, bot.folderWorkspaceId, lineageOf(), bot.id, others)
  }
}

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
    return 2
  }
  if (
    row.needsYou > 0 ||
    row.dot === 'permission' ||
    (row.kind === 'bot' && row.line?.kind === 'needYouElsewhere')
  ) {
    return 0
  }
  if (row.dot === 'working' || (row.kind === 'bot' && row.line?.kind === 'workingElsewhere')) {
    return 1
  }
  return 2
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
    row.offline ? 0 : row.pending ? 1 : 2,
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
  // Prefer the exact displayed row timestamp so visible ages stay monotonic across machines.
  if (lineAt !== null && lineAt > 0) {
    return lineAt
  }
  return Math.max(
    lastChatActivityAt ?? 0,
    typeof createdAt === 'number' ? createdAt : 0,
    ...agentTimes
  )
}
