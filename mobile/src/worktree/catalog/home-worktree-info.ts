import type { AgentWorkingMode } from '../../../../src/shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage } from '../../../../src/shared/worktree/lineage-types'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import type { Worktree } from '../workspace-list/workspace-list-types'
import type { WorktreeCatalogSnapshot } from './worktree-catalog-snapshot-client'

export type HomeWorktreeSummary = {
  worktreeId: string
  repo: string
  branch: string
  displayName: string
  liveTerminalCount: number
  status?: 'working' | 'active' | 'permission' | 'done' | 'inactive'
  hasHostSidebarActivity?: boolean
  unread?: boolean
  isArchived?: boolean
  isActive?: boolean
  lastOutputAt?: number
  sidebarStatus?: string
  workingMode?: AgentWorkingMode
  agents?: RuntimeWorktreeAgentRow[]
}

/** One agent on a desktop, with the workspace it runs in. */
export type HomeAgentEntry = Readonly<{
  worktreeId: string
  workspaceName: string
  repo: string
  branch: string
  agent: RuntimeWorktreeAgentRow
  /** Set when the agent is a bot's chat in its home: the row names and pictures the bot. */
  bot?: HomeAgentBot
  /** Set when the agent runs on a host the desktop relays to (its WSL host or a paired server), not on the desktop. */
  executionHost?: Readonly<{ id: ExecutionHostId; label: string }>
}>

/** A listed workspace, so search can find one with no agent. */
export type HomeWorkspaceEntry = Readonly<{
  worktreeId: string
  workspaceName: string
  repo: string
  branch: string
}>
export type HomeAgentBot = Readonly<{ id: string; name: string; avatar: string | null }>

export type HostWorktreeInfo = {
  hostId: string
  totalWorktrees: number
  activeCount: number
  /** Every unarchived workspace from this connection's latest list read. */
  workspaces?: readonly HomeWorkspaceEntry[]
  /** Every agent from this connection's latest list read. */
  agents?: readonly HomeAgentEntry[]
  /** This connection's rows and folder records from its latest list read, for its bots' workers. */
  rows?: readonly Worktree[]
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
}

/** One entry per listed workspace, named the way its rows show it. */
export function homeWorkspaceEntries(
  worktrees: readonly HomeWorktreeSummary[]
): HomeWorkspaceEntry[] {
  return worktrees.map((worktree) => ({
    worktreeId: worktree.worktreeId,
    workspaceName: worktree.displayName || worktree.repo,
    repo: worktree.repo,
    branch: worktree.branch
  }))
}

export function homeAgentEntries(
  // A WSL host's rows carry these too, so its agents list as the desktop's own do.
  worktrees: readonly Pick<
    HomeWorktreeSummary,
    'worktreeId' | 'displayName' | 'repo' | 'branch' | 'agents'
  >[],
  botByHomeId: ReadonlyMap<string, HomeAgentBot> = new Map()
): HomeAgentEntry[] {
  return worktrees.flatMap((worktree) => {
    if (!Array.isArray(worktree.agents)) {
      return []
    }
    const bot = botByHomeId.get(worktree.worktreeId)
    return worktree.agents.map((agent) => ({
      worktreeId: worktree.worktreeId,
      workspaceName: bot?.name || worktree.displayName || worktree.repo,
      repo: worktree.repo,
      branch: worktree.branch,
      agent,
      ...(bot ? { bot } : {})
    }))
  })
}

/** One desktop's counts read, as its card and the Agents list see it. */
export type HomeWorktreeRead = {
  data:
    | {
        totalWorktrees: number
        activeCount: number
        agents: readonly HomeAgentEntry[]
        workspaces?: readonly HomeWorkspaceEntry[]
        unreadWorktreeIds?: readonly string[]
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
  const live = isLive(hostId, read.dataUpdatedAt)
  const agents = data.agents.length > 0 ? data.agents : undefined
  return {
    hostId,
    totalWorktrees: data.totalWorktrees,
    activeCount: data.activeCount,
    ...(live ? { agents: data.agents } : agents ? { lastSeenAgents: agents } : {}),
    // Only a live read's workspaces can be opened from search.
    ...(live && data.workspaces ? { workspaces: data.workspaces } : {}),
    ...(live && data.unreadWorktreeIds ? { unreadWorktreeIds: data.unreadWorktreeIds } : {}),
    ...(live && data.catalog ? { rows: data.catalog.worktrees } : {}),
    ...(live && data.folderRecords?.records
      ? { workspaceLineage: data.folderRecords.records }
      : {}),
    ...(failed ? { catalogUnavailable: true, staleCounts: true } : {}),
    countsProvenAt: read.dataUpdatedAt
  }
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
