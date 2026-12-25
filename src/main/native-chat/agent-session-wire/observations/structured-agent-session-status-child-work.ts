// Broadcast only child facts and minute-scale freshness; per-tick usage/clocks stay on the chat’s background channel.

import {
  agentChildWorkFencesEqual,
  type AgentChildWorkRecord
} from '#shared/agent-status/child-work/agent-status-child-work'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionBackgroundTask } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { agentChildWorkViewsEqual } from '../../../../shared/agent-status/child-work/agent-status-child-work-view-wire'
import { structuredChildWorkLegacyTasks } from '../../../../shared/agent-session/background-tasks/structured-agent-session-child-work-legacy'
import { structuredRunningChildWork } from '../../../../shared/agent-status/child-work/agent-child-work-listing'

/** Summary readers show minute-level staleness; index-wise comparison requires stable insertion order. */
export const SUMMARY_CHILD_CLOCK_TOLERANCE_MS = 60_000

export type StructuredStatusChildWork = {
  children?: AgentChildWorkView[]
  backgroundTasks?: AgentSessionBackgroundTask[]
}

/** Derive running views and legacy tasks together, excluding usage from global summaries. */
export function structuredStatusChildWork(
  views: readonly AgentChildWorkView[] | undefined,
  provider: StructuredAgentId
): StructuredStatusChildWork {
  const running = views ? structuredRunningChildWork(views) : []
  if (running.length === 0) {
    return {}
  }
  // A workflow's tree is read only from the chat channel.
  const children = running.map(
    ({ totalTokens: _totalTokens, workflow: _workflow, ...view }) => view
  )
  // Old clients treat failed blocked tasks as live, so legacy lists must contain running records only.
  const { tasks } = structuredChildWorkLegacyTasks(children, provider)
  return { children, ...(tasks ? { backgroundTasks: tasks } : {}) }
}

/** Exclude per-tick usage from global broadcasts; chat background channels retain it. */
export function structuredStatusChildWorkFields(
  views: readonly AgentChildWorkView[] | undefined,
  provider: StructuredAgentId
): StructuredStatusChildWork {
  const { children, backgroundTasks } = structuredStatusChildWork(views, provider)
  return {
    ...(backgroundTasks && backgroundTasks.length > 0
      ? { backgroundTasks: backgroundTasks.map(({ totalTokens: _tokens, ...task }) => task) }
      : {}),
    ...(children ? { children } : {})
  }
}

export function structuredStatusChildrenEqual(
  a: readonly AgentChildWorkView[] | undefined,
  b: readonly AgentChildWorkView[] | undefined
): boolean {
  return agentChildWorkViewsEqual(a, b, SUMMARY_CHILD_CLOCK_TOLERANCE_MS)
}

/** A provisional Stop can still be superseded by an exit that wakes the agent. */
export function omitConfirmedCommandStops(
  views: AgentChildWorkView[] | undefined,
  readRecords: () => AgentChildWorkRecord[] | undefined
): AgentChildWorkView[] | undefined {
  if (!views?.some((row) => row.kind === 'command' && row.outcome === 'cancelled')) {
    return views
  }
  const records = readRecords()
  if (!records) {
    return views
  }
  const confirmed = new Map(
    records
      .filter((row) => row.kind === 'command' && row.outcome === 'cancelled' && !row.outcomeBasis)
      .map((row) => [row.childWorkId, row.invocation])
  )
  return views.filter((row) => {
    const stopped = confirmed.get(row.id)
    return (
      !stopped ||
      row.kind !== 'command' ||
      row.outcome !== 'cancelled' ||
      !agentChildWorkFencesEqual(stopped, row.invocation)
    )
  })
}
