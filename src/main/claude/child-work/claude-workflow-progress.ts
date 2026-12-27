// `task_progress.workflow_progress` is an undocumented CLI field: read every part of it defensively.

import {
  agentChildWorkWorkflowAgentFacts,
  AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX,
  AGENT_CHILD_WORK_WORKFLOW_ERROR_MAX_LENGTH,
  AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH,
  isWorkflowAgentStoppedWithRun,
  type AgentChildWorkWorkflow,
  type AgentChildWorkWorkflowAgent,
  type AgentChildWorkWorkflowAgentState,
  type AgentChildWorkWorkflowCounts,
  type AgentChildWorkWorkflowPhase
} from '../../../shared/agent-status/child-work/agent-status-child-work-workflow'
import { normalizeChildWorkText } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { claudeLimitLine } from '../structured/journal/claude-limit-line'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'

function entryIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function label(value: unknown): string | undefined {
  return normalizeChildWorkText(value, AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH)
}

function errorText(value: unknown): string | undefined {
  const max = AGENT_CHILD_WORK_WORKFLOW_ERROR_MAX_LENGTH
  const text = normalizeChildWorkText(value, max * 2)
  if (!text || text.length <= max) {
    return text
  }
  return `${normalizeChildWorkText(text, max - 1)}…`
}

/** Same reading as Claude Desktop: an error outranks a missing start, and `start` without one is queued. */
function agentState(entry: Record<string, unknown>): AgentChildWorkWorkflowAgentState {
  if (entry.state === 'done') {
    return 'done'
  }
  if (entry.state === 'error') {
    return 'failed'
  }
  const started =
    entry.state === 'progress' || (entry.state === 'start' && entry.startedAt !== undefined)
  return started ? 'running' : 'queued'
}

function agentFacts(entry: Record<string, unknown>, state: AgentChildWorkWorkflowAgentState) {
  return agentChildWorkWorkflowAgentFacts({
    agentId: entry.agentId,
    model: label(entry.model),
    ...(state === 'running'
      ? { toolName: label(entry.lastToolName), activity: label(entry.lastToolSummary) }
      : {}),
    tokens: entry.tokens,
    toolCalls: entry.toolCalls,
    startedAt: entry.startedAt,
    durationMs: entry.durationMs
  })
}

/** What a capped agent list keeps first. */
const KEEP_ORDER: readonly AgentChildWorkWorkflowAgentState[] = [
  'failed',
  'running',
  'queued',
  'done'
]

function emptyCounts(): AgentChildWorkWorkflowCounts {
  return { total: 0, done: 0, failed: 0, queued: 0 }
}

/** Each snapshot is complete. Undefined means this frame carried none, so the last one stands. */
export function claudeWorkflowProgress(value: unknown): AgentChildWorkWorkflow | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const phases = new Map<number, AgentChildWorkWorkflowPhase>()
  const agents = new Map<number, AgentChildWorkWorkflowAgent>()
  const phaseAt = (index: number, title: unknown): AgentChildWorkWorkflowPhase => {
    const known = phases.get(index)
    if (known) {
      // A title can arrive after the agents that first named the phase.
      known.title ||= label(title) ?? ''
      return known
    }
    const phase = { index, title: label(title) ?? '', ...emptyCounts() }
    phases.set(index, phase)
    return phase
  }
  for (const item of value) {
    const entry = claudeRecord(item)
    const index = entryIndex(entry?.index)
    if (!entry || index === undefined) {
      continue
    }
    if (entry.type === 'workflow_phase') {
      phaseAt(index, entry.title)
      continue
    }
    const name = label(entry.label)
    if (entry.type !== 'workflow_agent' || !name) {
      continue
    }
    const phaseIndex = entryIndex(entry.phaseIndex)
    if (phaseIndex !== undefined) {
      phaseAt(phaseIndex, entry.phaseTitle)
    }
    const state = agentState(entry)
    const error = state === 'failed' ? errorText(entry.error) : undefined
    agents.set(index, {
      index,
      label: name,
      ...(phaseIndex !== undefined ? { phaseIndex } : {}),
      state,
      ...agentFacts(entry, state),
      ...(error ? { error } : {})
    })
  }
  if (phases.size === 0 && agents.size === 0) {
    return undefined
  }
  const keptPhases = new Map(
    [...phases.values()]
      .sort((a, b) => a.index - b.index)
      .slice(0, AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX)
      .map((phase) => [phase.index, phase])
  )
  // Count before truncating agents, so a capped list never understates a phase.
  const unphased = emptyCounts()
  for (const agent of agents.values()) {
    if (agent.phaseIndex !== undefined && !keptPhases.has(agent.phaseIndex)) {
      // Readers group by listed phases, so an agent of a dropped one reads as unphased.
      delete agent.phaseIndex
    }
    const counts =
      (agent.phaseIndex !== undefined ? keptPhases.get(agent.phaseIndex) : undefined) ?? unphased
    counts.total += 1
    counts.done += agent.state === 'done' ? 1 : 0
    counts.failed += agent.state === 'failed' ? 1 : 0
    counts.queued += agent.state === 'queued' ? 1 : 0
    if (isWorkflowAgentStoppedWithRun(agent)) {
      counts.stopped = (counts.stopped ?? 0) + 1
    }
  }
  return {
    phases: [...keptPhases.values()],
    agents: [...agents.values()]
      .sort((a, b) => KEEP_ORDER.indexOf(a.state) - KEEP_ORDER.indexOf(b.state))
      .slice(0, AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX)
      .sort((a, b) => a.index - b.index),
    ...(unphased.total > 0 ? { unphased } : {})
  }
}

/** Agents a usage limit stopped. Undefined means this frame carried no snapshot, so the last count stands. */
export function usageLimitedWorkflowAgents(value: unknown): number | undefined {
  return Array.isArray(value)
    ? value.filter((item) => {
        const entry = claudeRecord(item)
        return (
          entry?.type === 'workflow_agent' &&
          entry.state === 'error' &&
          typeof entry.error === 'string' &&
          claudeLimitLine(entry.error, Date.now()) !== null
        )
      }).length
    : undefined
}
