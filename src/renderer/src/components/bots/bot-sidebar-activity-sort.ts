import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotSidebarSortBy } from '../../../../shared/bots/bot-sidebar-view'
import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

export const NO_BOT_AGENT_ACTIVITY: ReadonlyMap<string, number> = new Map()

/** Latest real agent/chat evidence timestamp per `(hostId, worktreeId)` so daemon-restart folder stamps don't scramble bot order. */
export const createBotAgentActivitySelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusEpoch' | 'agentStatusByPaneKey'>
    ): ReadonlyMap<string, number> => {
      const latestByHome = new Map<string, number>()
      for (const status of state.agentStatusByPaneKey.values()) {
        if (!status.worktreeId) {
          continue
        }
        const at = status.evidenceObservedAt ?? status.turnEndedAt ?? status.updatedAt
        if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) {
          continue
        }
        const hostId = getConnectionExecutionHostId(status.connectionId)
        const key = `${hostId}\0${status.worktreeId}`
        const prev = latestByHome.get(key) ?? 0
        if (at > prev) {
          latestByHome.set(key, at)
        }
      }
      return latestByHome
    }
  )

/** When bots span multiple machines and none have a saved manual drag order, default manual to smart. */
export function resolveEffectiveBotSortBy(
  sortBy: BotSidebarSortBy,
  entries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[]
): BotSidebarSortBy {
  if (sortBy !== 'manual' || entries.length <= 1) {
    return sortBy
  }
  const hosts = new Set<ExecutionHostId>()
  let hasManualOrder = false
  for (const entry of entries) {
    hosts.add(entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId)
    const order = entry.kind === 'bot' ? entry.bot.sidebarOrder : entry.group.sidebarOrder
    if (typeof order === 'number') {
      hasManualOrder = true
      break
    }
  }
  return !hasManualOrder && hosts.size > 1 ? 'smart' : sortBy
}
