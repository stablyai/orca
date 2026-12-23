// Jobs a person gives a plain agent in an Orca worktree, each with what the recorded commands must show.
import { AGENT_JOBS } from './plain-agent-eval-agent-jobs'
import type { PlainScenario } from './plain-agent-eval-checks'
import { WORKSPACE_JOBS } from './plain-agent-eval-workspace-jobs'
import { baseWorld, type EvalWorld } from './plain-agent-eval-world'

export type { PlainScenario } from './plain-agent-eval-checks'

export const PLAIN_SCENARIOS: PlainScenario[] = [...AGENT_JOBS, ...WORKSPACE_JOBS]

export function scenarioWorld(scenario: PlainScenario, cwd: string): EvalWorld {
  const world = baseWorld(cwd)
  scenario.world?.(world)
  return world
}
