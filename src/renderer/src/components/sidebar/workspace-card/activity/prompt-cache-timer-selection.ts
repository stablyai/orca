import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { mainAgentDoneAt } from '../../../../../../shared/agent-status/lifecycle/main-agent-status'

/** When a Claude row's last turn ended; null when it has nothing cached. Undefined means no row, or one without
 * a main agent that is not done (hooks off, an older host), which leaves the pane to its title timer. */
export function getRowPromptCacheStartedAt(
  entry: AgentStatusEntry | undefined
): number | null | undefined {
  if (!entry || (!entry.mainAgent && entry.state !== 'done')) {
    return undefined
  }
  if (
    entry.agentType !== 'claude' ||
    // An opened session that has not run a turn yet has nothing cached.
    entry.sessionBoundary ||
    entry.restoredUnconfirmed ||
    entry.paneSleep ||
    // A rejected launch publishes a done row before any conversation exists.
    (entry.mainAgent?.outcome === 'failure' && !entry.prompt && !entry.lastAssistantMessage)
  ) {
    return null
  }
  // A WSL guest dates its main agent on its own clock; the row that ended with the turn has this machine's.
  const leadBefore = entry.stateHistory.at(-1)?.mainAgent
  if (entry.state === 'done' && leadBefore?.state === 'working') {
    return entry.stateStartedAt
  }
  return mainAgentDoneAt(entry) ?? null
}

export function getMostUrgentPromptCacheStartedAt(
  rows: readonly Pick<DashboardAgentRow, 'entry' | 'rowSource'>[],
  cacheTimerByKey: Record<string, number | null>
): number | null {
  let oldest: number | null = null
  for (const { entry, rowSource } of rows) {
    if (rowSource === 'subagent') {
      continue
    }
    const rowStartedAt = getRowPromptCacheStartedAt(entry)
    const startedAt = rowStartedAt === undefined ? cacheTimerByKey[entry.paneKey] : rowStartedAt
    if (startedAt != null && (oldest === null || startedAt < oldest)) {
      oldest = startedAt
    }
  }
  return oldest
}
