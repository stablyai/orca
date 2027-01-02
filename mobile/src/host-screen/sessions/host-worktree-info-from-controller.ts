import { isLocalExecutionHost } from '#shared/execution-host/execution-host'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import type { HostBotListing } from '../../bots/host-bot-listing'
import {
  appendHomeAgentEntries,
  type HomeAgentBot,
  type HomeAgentEntry,
  type HostWorktreeInfo
} from '../../worktree/catalog/home-worktree-info'
import type { WorktreeHostContextOf } from '../../worktree/row-presentation/worktree-host-context-labels'
import { isWorktreeActive } from '../../worktree/workspace-list/workspace-row-filtering'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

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
  connected: boolean
  loaded: boolean
  catalogError: string | null
  readAt: number | null
}): HostWorktreeInfo {
  const { hostId, worktrees, bots, hostContextOf, connected, loaded, catalogError, readAt } = args
  const botByHomeId = botMapFromListings(bots)
  const agents: HomeAgentEntry[] = []
  const unreadWorktreeIds: string[] = []
  let totalWorktrees = 0
  let activeCount = 0

  for (const row of worktrees) {
    if (row.isArchived === true || row.idleCompanion) {
      continue
    }
    const bot = botByHomeId.get(row.worktreeId)
    const before = agents.length
    appendHomeAgentEntries(agents, row, bot)
    const context = hostContextOf(row)
    if (
      context?.hostContextHostId &&
      context.hostContextLabel &&
      !isLocalExecutionHost(context.hostContextHostId)
    ) {
      const executionHost = {
        id: context.hostContextHostId,
        label: context.hostContextLabel
      }
      for (let i = before; i < agents.length; i++) {
        agents[i] = { ...agents[i], executionHost }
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
  return {
    hostId,
    totalWorktrees,
    activeCount,
    ...(live ? { agents, unreadWorktreeIds } : agents.length > 0 ? { lastSeenAgents: agents } : {}),
    ...(catalogError !== null ? { catalogUnavailable: true } : {}),
    countsProvenAt: readAt ?? undefined
  }
}
