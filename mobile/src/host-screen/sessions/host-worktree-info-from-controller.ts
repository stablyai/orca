import { isLocalExecutionHost, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import type { HostBotListing } from '../../bots/host-bot-listing'
import {
  appendHomeAgentEntries,
  type HomeAgentBot,
  type HomeAgentEntry,
  type HostWorktreeInfo
} from '../../worktree/catalog/home-worktree-info'
import { routeExecutionHostOf } from '../../worktree/row-presentation/host-list-highlight'
import {
  resolveWorktreeHostId,
  type WorktreeHostContextOf
} from '../../worktree/row-presentation/worktree-host-context-labels'
import { isWorktreeActive } from '../../worktree/workspace-list/workspace-row-filtering'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

const NO_REPO_HOSTS: ReadonlyMap<string, ExecutionHostId> = new Map()

function botMapFromListings(bots: readonly HostBotListing[]): Map<string, HomeAgentBot> {
  const byHomeId = new Map<string, HomeAgentBot>()
  for (const listing of bots) {
    if (listing.kind !== 'listed') {
      continue
    }
    for (const bot of listing.bots) {
      byHomeId.set(botHomeWorktreeId(bot), {
        id: bot.id,
        name: bot.name,
        avatar: bot.avatar ?? null,
        chatSessionId:
          'chatSessionId' in bot && typeof bot.chatSessionId === 'string' ? bot.chatSessionId : null
      })
    }
  }
  return byHomeId
}

/** Projects the host screen's live worktree catalog into the shape `buildAgentList` consumes. */
export function buildHostWorktreeInfoFromController(args: {
  hostId: string
  worktrees: readonly Worktree[]
  bots: readonly HostBotListing[]
  hostContextOf: WorktreeHostContextOf
  repoHostIdByRepoId?: ReadonlyMap<string, ExecutionHostId>
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
  serverHosts?: readonly { hostId: ExecutionHostId; label: string }[]
  connected: boolean
  loaded: boolean
  catalogError: string | null
  readAt: number | null
}): HostWorktreeInfo {
  const {
    hostId,
    worktrees,
    bots,
    hostContextOf,
    repoHostIdByRepoId = NO_REPO_HOSTS,
    hostLabelById,
    serverHosts,
    connected,
    loaded,
    catalogError,
    readAt
  } = args
  const botByHomeId = botMapFromListings(bots)
  const agents: HomeAgentEntry[] = []
  const unreadWorktreeIds: string[] = []
  const threadHostsById = new Map<ExecutionHostId, NonNullable<HomeAgentEntry['executionHost']>>()
  for (const server of serverHosts ?? []) {
    threadHostsById.set(server.hostId, { id: server.hostId, label: server.label })
  }
  let totalWorktrees = 0
  let activeCount = 0

  for (const row of worktrees) {
    if (row.isArchived === true || row.idleCompanion) {
      continue
    }
    const bot = botByHomeId.get(row.worktreeId)
    const before = agents.length
    appendHomeAgentEntries(agents, row, bot)
    const resolvedHostId = resolveWorktreeHostId(row, repoHostIdByRepoId)
    const repoHostId = !isLocalExecutionHost(resolvedHostId) ? resolvedHostId : undefined
    const execHostId = routeExecutionHostOf(resolvedHostId)
    const context = hostContextOf(row)
    const executionHost = execHostId
      ? {
          id: execHostId,
          label:
            context?.hostContextLabel ??
            hostLabelById?.get(execHostId) ??
            threadHostsById.get(execHostId)?.label ??
            execHostId
        }
      : undefined
    if (executionHost) {
      threadHostsById.set(executionHost.id, executionHost)
    }
    if (repoHostId || executionHost) {
      for (let i = before; i < agents.length; i++) {
        agents[i] = {
          ...agents[i],
          ...(repoHostId ? { repoHostId } : {}),
          ...(executionHost ? { executionHost } : {})
        }
      }
    }
    if (row.unread === true) {
      unreadWorktreeIds.push(row.worktreeId)
    }
    if (!bot && row.botHome !== true) {
      totalWorktrees++
      if (isWorktreeActive(row)) {
        activeCount++
      }
    }
  }

  const live = connected && loaded && catalogError === null
  const threadHosts = [...threadHostsById.values()]
  return {
    hostId,
    totalWorktrees,
    activeCount,
    ...(live ? { agents, unreadWorktreeIds } : agents.length > 0 ? { lastSeenAgents: agents } : {}),
    ...(threadHosts.length > 0 ? { threadHosts } : {}),
    ...(catalogError !== null ? { catalogUnavailable: true } : {}),
    countsProvenAt: readAt ?? undefined
  }
}
