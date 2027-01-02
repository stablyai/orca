import {
  isLocalExecutionHost,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { AgentWorkingMode } from '../../../../src/shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage } from '../../../../src/shared/worktree/lineage-types'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { withoutEmptyChatRows } from '../row-presentation/worktree-host-row-identity'
import type { MobileLineageStores } from '../agent-lineage/mobile-workspace-lineage'
import type { Worktree } from '../workspace-list/workspace-list-types'
import type { WorktreeCatalogSnapshot } from './worktree-catalog-snapshot-client'

export type HomeWorktreeSummary = {
  worktreeId: string
  hostId?: ExecutionHostId
  repo: string
  branch: string
  displayName: string
  liveTerminalCount: number
  status?: 'working' | 'active' | 'permission' | 'done' | 'inactive'
  hasHostSidebarActivity?: boolean
  unread?: boolean
  isArchived?: boolean
  idleCompanion?: true
  isActive?: boolean
  lastOutputAt?: number
  sidebarStatus?: string
  workingMode?: AgentWorkingMode
  linkedPR?: RuntimeWorktreePsSummary['linkedPR']
  agents?: RuntimeWorktreeAgentRow[]
}

/** One agent on a desktop, with the workspace it runs in. */
export type HomeAgentEntry = Readonly<{
  worktreeId: string
  workspaceName: string
  repo: string
  branch: string
  agent: RuntimeWorktreeAgentRow
  /** The workspace's pull request; absent on a bot's chat, and when the host names none. */
  pullRequest?: Readonly<{ number: number; state: string }>
  /** Set when the agent is a bot's chat in its home: the row names and pictures the bot. */
  bot?: HomeAgentBot
  /** Repository's owning host when non-local (e.g. `ssh:...` or `runtime:...`). */
  repoHostId?: ExecutionHostId
  /** Set when the agent runs on a host the desktop relays to (its WSL host or a paired server), not on the desktop. */
  executionHost?: Readonly<{ id: ExecutionHostId; label: string }>
}>

export type HomeAgentBot = Readonly<{
  id: string
  name: string
  avatar: string | null
  /** Its Home Chat; null until the bot has one. */
  chatSessionId: string | null
}>

export type HostWorktreeInfo = {
  hostId: string
  totalWorktrees: number
  activeCount: number
  /** Every agent from this connection's latest list read. */
  agents?: readonly HomeAgentEntry[]
  /** This connection's rows and folder records from its latest list read, for its bots' workers. */
  rows?: readonly Worktree[]
  writesSeen?: number
  botHomeWorktreeIds?: readonly string[]
  lineageStores?: MobileLineageStores
  wslWorkspaces?: readonly {
    hostId: MobileRelayHost['hostId']
    writesSeen?: number
    rows: readonly Worktree[]
  }[]
  /** The hosts listed here through it whose threads it passes changes on to. */
  threadHosts?: readonly NonNullable<HomeAgentEntry['executionHost']>[]
  workspaceLineage?: Readonly<Record<string, WorkspaceLineage>>
  /** This connection's unread rows, by worktree id. */
  unreadWorktreeIds?: readonly string[]
  /** The agents of a read the connection has since lost: what they were, not what they are. */
  lastSeenAgents?: readonly HomeAgentEntry[]
  catalogUnavailable?: boolean
  /** Its relayed hosts whose rows can't be sent in one reply: their agents aren't listed. */
  tooLargeHosts?: readonly { hostId: string; label: string }[]
  // The counts are the last proven ones, kept across a failed refresh.
  staleCounts?: boolean
  // Epoch ms of the last proven counts.
  countsProvenAt?: number
  catalogRuntimeId?: string
}

type AgentWorkspace = Pick<
  HomeWorktreeSummary,
  'worktreeId' | 'hostId' | 'displayName' | 'repo' | 'branch' | 'linkedPR' | 'agents'
>

// Only what a row draws: check results change far more often and would redraw it.
function rowPullRequest({ linkedPR }: AgentWorkspace): HomeAgentEntry['pullRequest'] {
  return typeof linkedPR?.number === 'number' && typeof linkedPR.state === 'string'
    ? { number: linkedPR.number, state: linkedPR.state }
    : undefined
}

/** A sparse or faulty row can leave its words out, and lists read them as text. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

export function appendHomeAgentEntries(
  entries: HomeAgentEntry[],
  worktree: AgentWorkspace,
  bot?: HomeAgentBot
): void {
  const { agents } = worktree
  if (!Array.isArray(agents)) {
    return
  }
  const pullRequest = bot ? undefined : rowPullRequest(worktree)
  const repoHost = normalizeExecutionHostId(worktree.hostId)
  const repoHostId = repoHost && !isLocalExecutionHost(repoHost) ? repoHost : undefined
  for (let i = 0; i < agents.length; i++) {
    if (!(i in agents)) {
      continue
    }
    const agent = agents[i]
    entries.push({
      worktreeId: worktree.worktreeId,
      workspaceName: bot?.name || textOf(worktree.displayName) || textOf(worktree.repo),
      repo: textOf(worktree.repo),
      branch: textOf(worktree.branch),
      agent,
      ...(repoHostId ? { repoHostId } : {}),
      ...(pullRequest ? { pullRequest } : {}),
      ...(bot ? { bot } : {})
    })
  }
}

export function homeAgentEntries(
  worktrees: readonly AgentWorkspace[],
  botByHomeId?: ReadonlyMap<string, HomeAgentBot>
): HomeAgentEntry[] {
  const entries: HomeAgentEntry[] = []
  worktrees.forEach((worktree) => {
    appendHomeAgentEntries(entries, worktree, botByHomeId?.get(worktree.worktreeId))
  })
  return entries
}

/** One desktop's counts read, as its card and the Agents list see it. */
export type HomeWorktreeRead = {
  data:
    | {
        totalWorktrees: number
        activeCount: number
        writesSeen?: number
        agents: readonly HomeAgentEntry[]
        unreadWorktreeIds?: readonly string[]
        botHomeWorktreeIds?: readonly string[]
        catalog?: WorktreeCatalogSnapshot
        folderRecords?: {
          ids: string | null
          records: Readonly<Record<string, WorkspaceLineage>> | undefined
        }
      }
    | undefined
  dataUpdatedAt: number
  // The latest read failed; counts it had stay, as stale ones.
  failed: boolean
}

/**
 * A card's worktree info, or undefined while nothing is known. Agents read on this connection are live;
 * older ones, from a lost connection or an earlier launch's store (which keeps none), are only last seen.
 */
export function homeWorktreeInfo(
  hostId: string,
  read: HomeWorktreeRead,
  isLive: (hostId: string, readAt: number) => boolean
): HostWorktreeInfo | undefined {
  const { data, failed } = read
  if (!data) {
    // Never claim a count the host has not proven (STA-3123).
    return failed
      ? { hostId, totalWorktrees: 0, activeCount: 0, catalogUnavailable: true }
      : undefined
  }
  // A stored copy keeps counts alone, so even one written on this connection lists no agents.
  const live = isLive(hostId, read.dataUpdatedAt) ? data.catalog : undefined
  const agents = data.agents.length > 0 ? data.agents : undefined
  return {
    hostId,
    totalWorktrees: data.totalWorktrees,
    activeCount: data.activeCount,
    ...(live ? { agents: data.agents } : agents ? { lastSeenAgents: agents } : {}),
    ...(live && data.unreadWorktreeIds ? { unreadWorktreeIds: data.unreadWorktreeIds } : {}),
    ...(live
      ? {
          rows: failed ? withoutEmptyChatRows(live.worktrees) : live.worktrees,
          writesSeen: data.writesSeen,
          botHomeWorktreeIds: data.botHomeWorktreeIds
        }
      : {}),
    ...(live && data.folderRecords?.records
      ? { workspaceLineage: data.folderRecords.records }
      : {}),
    ...(failed ? { catalogUnavailable: true, staleCounts: true } : {}),
    ...(data.catalog?.runtimeId ? { catalogRuntimeId: data.catalog.runtimeId } : {}),
    countsProvenAt: read.dataUpdatedAt
  }
}

// Project only while browsing Workspaces. Counts and Sessions already consume the raw catalog.
export function listedWorkspaces(info: HostWorktreeInfo): Worktree[] {
  const botHomes = new Set(info.botHomeWorktreeIds)
  const listed: Worktree[] = []
  for (const row of info.rows ?? []) {
    if (
      row.isArchived === true ||
      row.idleCompanion ||
      row.botHome === true ||
      botHomes.has(row.worktreeId)
    ) {
      continue
    }
    // Home accepts sparse catalog rows. The list searches and renders these fields as strings.
    if (
      [row.repo, row.repoId, row.displayName, row.branch, row.path].every(
        (field) => typeof field === 'string'
      )
    ) {
      listed.push(row)
      continue
    }
    const repo = typeof row.repo === 'string' ? row.repo : ''
    listed.push({
      ...row,
      repo,
      repoId: typeof row.repoId === 'string' ? row.repoId : repo || row.worktreeId,
      displayName: typeof row.displayName === 'string' ? row.displayName : '',
      branch: typeof row.branch === 'string' ? row.branch : '',
      path: typeof row.path === 'string' ? row.path : ''
    })
  }
  for (const host of info.wslWorkspaces ?? []) {
    const seen = new Set(
      listed.filter((row) => row.hostId === host.hostId).map((row) => row.worktreeId)
    )
    for (const row of host.rows) {
      if (!seen.has(row.worktreeId)) {
        listed.push({ ...row, hostId: host.hostId })
        seen.add(row.worktreeId)
      }
    }
  }
  return listed
}

/** The host card's worktree line, or null when nothing is known yet. */
export function homeHostWorktreeSummary(
  info: HostWorktreeInfo | undefined,
  t: Translate = translate
): string | null {
  if (!info) {
    return null
  }
  // Never claim a count the host has not proven (STA-3123).
  if (info.catalogUnavailable && !info.staleCounts) {
    return t('home.hostCard.workspaceListUnavailable', 'Workspace list unavailable')
  }
  // Retained counts read the same as fresh ones; a "Last known" prefix cost the row too much width.
  // "Workspaces", as the computer's page it opens calls them.
  const workspaces = t('home.hostCard.workspaceCount', '{{count}} workspaces', {
    count: info.totalWorktrees,
    defaultValue_one: '{{count}} workspace'
  })
  return info.activeCount > 0
    ? `${workspaces} · ${t('home.hostCard.activeCount', '{{count}} active', {
        count: info.activeCount
      })}`
    : workspaces
}
