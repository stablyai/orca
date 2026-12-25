import { useState } from 'react'
import {
  WORKFLOW_RUN_PHASE_AGENT_LIMIT,
  type WorkflowRunPhase
} from '#shared/agent-status/presentation/workflow-run-view'

type Hold = 'pointer' | 'focus'
type HeldPhase = Pick<WorkflowRunPhase, 'autoOpen'> & { order: number[]; shown: number }

/** The phases with every agent where it stood when the hold began: states still update in place,
 *  agents that start meanwhile come after the ones already listed. */
export function heldWorkflowPhases(
  live: readonly WorkflowRunPhase[],
  held: ReadonlyMap<number | null, HeldPhase>
): WorkflowRunPhase[] {
  return live.map((phase) => {
    const kept = held.get(phase.index)
    if (!kept) {
      return phase
    }
    const place = new Map(kept.order.map((index, at) => [index, at]))
    const listed = [...phase.agents, ...phase.rest]
    const agents = [
      ...listed
        .filter((agent) => place.has(agent.index))
        .sort((a, b) => place.get(a.index)! - place.get(b.index)!),
      ...listed.filter((agent) => !place.has(agent.index))
    ]
    const shown =
      agents.length > kept.order.length && kept.shown === kept.order.length
        ? Math.max(kept.shown, WORKFLOW_RUN_PHASE_AGENT_LIMIT)
        : kept.shown
    return {
      ...phase,
      agents: agents.slice(0, shown),
      rest: agents.slice(shown),
      hidden: phase.total - Math.min(shown, agents.length),
      autoOpen: phase.autoOpen || kept.autoOpen
    }
  })
}

/** Holds the tree's order while the pointer or focus is in it, so no agent moves out from under a press. */
export function useHeldWorkflowPhases(live: readonly WorkflowRunPhase[]): {
  phases: readonly WorkflowRunPhase[]
  hold: (by: Hold) => void
  release: (by: Hold) => void
} {
  const [held, setHeld] = useState<{
    by: readonly Hold[]
    phases: ReadonlyMap<number | null, HeldPhase>
  } | null>(null)
  const phases = held ? heldWorkflowPhases(live, held.phases) : live
  return {
    phases,
    hold: (by) =>
      setHeld((current) =>
        current
          ? { ...current, by: [...current.by.filter((other) => other !== by), by] }
          : {
              by: [by],
              phases: new Map(
                live.map((phase) => [
                  phase.index,
                  {
                    autoOpen: phase.autoOpen,
                    order: [...phase.agents, ...phase.rest].map((agent) => agent.index),
                    shown: phase.agents.length
                  }
                ])
              )
            }
      ),
    release: (by) =>
      setHeld((current) => {
        const rest = current?.by.filter((other) => other !== by) ?? []
        return current && rest.length > 0 ? { ...current, by: rest } : null
      })
  }
}
