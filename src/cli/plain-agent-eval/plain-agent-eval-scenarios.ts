// Jobs a person gives a plain agent in an Orca worktree, each with what the recorded commands must show.
import { dirname } from 'node:path'
import { AGENT_JOBS } from './plain-agent-eval-agent-jobs'
import type { PlainScenario } from './plain-agent-eval-checks'
import { PAGE_JOBS } from './plain-agent-eval-page-jobs'
import { UNPROMPTED_JOBS } from './plain-agent-eval-unprompted-jobs'
import { WORKSPACE_JOBS } from './plain-agent-eval-workspace-jobs'
import { baseWorld, type EvalWorld } from './plain-agent-eval-world'

export type { PlainScenario } from './plain-agent-eval-checks'

export const PLAIN_SCENARIOS: PlainScenario[] = [
  ...AGENT_JOBS,
  ...WORKSPACE_JOBS,
  ...PAGE_JOBS,
  ...UNPROMPTED_JOBS
]

export function scenarioWorld(scenario: PlainScenario, cwd: string): EvalWorld {
  const world = baseWorld(cwd)
  scenario.world?.(world)
  if (!scenario.unprompted) {
    return world
  }
  // These jobs have the api worktrees on disk, beside the agent's own.
  const home = dirname(cwd)
  const moved: EvalWorld = JSON.parse(
    JSON.stringify(world)
      .replaceAll('/work/repos/api', `${home}/api`)
      .replaceAll('/work/api/', `${home}/`)
  )
  return moved
}
