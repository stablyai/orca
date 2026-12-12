import type { AgentStatusOrchestrationContext } from '../../../shared/agent-status/contracts/agent-status-types'

export type PluginAgentTask = Pick<AgentStatusOrchestrationContext, 'taskTitle' | 'dispatchStatus'>

const TASK_TITLES_TTL_MS = 1000
// A dispatch that ended leaves its pane, which then runs no task.
const ENDED_DISPATCH: ReadonlySet<PluginAgentTask['dispatchStatus']> = new Set([
  'completed',
  'failed',
  'circuit_broken'
])

/**
 * Each pane's active dispatched task title, by pane key: only that it runs one and its title,
 * never the dispatch's records. Kept for a second, since building it reads the orchestration
 * database and plugins may poll `agents.list`.
 */
export function pluginAgentTaskTitles(
  read: () => Readonly<Record<string, PluginAgentTask>>
): () => ReadonlyMap<string, string> {
  let last: { at: number; titles: ReadonlyMap<string, string> } | null = null
  return () => {
    const now = Date.now()
    if (last && now - last.at < TASK_TITLES_TTL_MS) {
      return last.titles
    }
    const titles = new Map(
      Object.entries(read()).flatMap(([paneKey, task]) =>
        ENDED_DISPATCH.has(task.dispatchStatus) ? [] : [[paneKey, task.taskTitle ?? ''] as const]
      )
    )
    last = { at: now, titles }
    return titles
  }
}
