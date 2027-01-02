import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX,
  AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH,
  type AgentChildWorkWorkflow,
  type AgentChildWorkWorkflowAgentState,
  type AgentChildWorkWorkflowCounts
} from '#shared/agent-status/child-work/agent-status-child-work-workflow'
import type { AcpWorkflowUpdate } from '../../acp/acp-dialects/acp-workflow-dialect'

type RunAgent = { label: string; phase?: string; state: AgentChildWorkWorkflowAgentState }
type Run = { name: string; agents: Map<number, RunAgent>; ended?: AcpWorkflowUpdate['state'] }

const shortText = (text: string): string =>
  normalizeChildWorkText(text, AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH) ?? ''

/** DeepSeek Harness's workflow runs, folded from its log into the snapshot the bar draws. */
export class DshWorkflowRuns {
  private readonly runs = new Map<string, Run>()
  private readonly changed = new Set<string>()

  get size(): number {
    return this.runs.size
  }

  start(runId: string, name: string): void {
    this.runs.set(runId, { name: shortText(name) || 'Workflow', agents: new Map() })
    this.changed.add(runId)
  }

  agentStarted(runId: string, seq: number, label: string, phase?: string): void {
    this.runs.get(runId)?.agents.set(seq, {
      label: shortText(label),
      ...(phase ? { phase: shortText(phase) } : {}),
      state: 'running'
    })
    this.changed.add(runId)
  }

  agentEnded(runId: string, seq: number, completed: boolean): void {
    const agent = this.runs.get(runId)?.agents.get(seq)
    if (agent) {
      agent.state = completed ? 'done' : 'failed'
      this.changed.add(runId)
    }
  }

  end(runId: string, state: 'completed' | 'failed' | 'stopped'): void {
    const run = this.runs.get(runId)
    if (run) {
      run.ended = state
      this.changed.add(runId)
    }
  }

  /** Drops what changed without a word: it is history. */
  forget(): void {
    for (const id of this.changed) {
      if (this.runs.get(id)?.ended) {
        this.runs.delete(id)
      }
    }
    this.changed.clear()
  }

  /** The runs that changed since the last call. */
  take(): AcpWorkflowUpdate[] {
    const updates = [...this.changed].flatMap((id): AcpWorkflowUpdate[] => {
      const run = this.runs.get(id)
      return run
        ? [{ id, name: run.name, state: run.ended ?? 'working', workflow: snapshot(run) }]
        : []
    })
    for (const update of updates) {
      if (update.state !== 'working') {
        this.runs.delete(update.id)
      }
    }
    this.changed.clear()
    return updates
  }
}

function snapshot(run: Run): AgentChildWorkWorkflow {
  const counts = (): AgentChildWorkWorkflowCounts => ({ total: 0, done: 0, failed: 0, queued: 0 })
  const phases: AgentChildWorkWorkflow['phases'] = []
  const agents: AgentChildWorkWorkflow['agents'] = []
  const unphased = counts()
  for (const [index, agent] of run.agents) {
    let phase = phases.find(({ title }) => title === agent.phase)
    if (!phase && agent.phase && phases.length < AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX) {
      phase = { index: phases.length, title: agent.phase, ...counts() }
      phases.push(phase)
    }
    const group = phase ?? unphased
    group.total += 1
    group.done += agent.state === 'done' ? 1 : 0
    group.failed += agent.state === 'failed' ? 1 : 0
    if (agents.length < AGENT_CHILD_WORK_WORKFLOW_ENTRY_MAX) {
      agents.push({
        index,
        label: agent.label,
        state: agent.state,
        ...(phase ? { phaseIndex: phase.index } : {})
      })
    }
  }
  return { phases, agents, ...(unphased.total > 0 ? { unphased } : {}) }
}
