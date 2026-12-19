import type {
  BundledSkillObserved,
  BundledSkillPlan
} from '../../../../shared/skills/bundled/bundled-skill-plan'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../shared/skills/discovery/skills'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { agentReadsSkill } from './agent-skill-coverage'
import { ORCHESTRATION_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../../../../shared/agent-launch/catalog/tui-agent-selection'

export type OrchestrationSkillAgentStatus = {
  agent: TuiAgent
  label: string
  installed: boolean
}

function normalizeSkillName(value: string): string {
  return value.trim().toLowerCase()
}

function basenameFromPath(pathValue: string): string {
  return pathValue.split(/[\\/]/).findLast(Boolean) ?? pathValue
}

function isOrchestrationSkill(skill: DiscoveredSkill): boolean {
  if (!skill.installed) {
    return false
  }
  const expected = normalizeSkillName(ORCHESTRATION_SKILL_NAME)
  return (
    normalizeSkillName(skill.name) === expected ||
    normalizeSkillName(basenameFromPath(skill.directoryPath)) === expected
  )
}

/** `skills` and `sources` must come from the same discovery scan. */
export function agentHasOrchestrationSkill(
  agent: TuiAgent,
  skills: readonly DiscoveredSkill[],
  sources: readonly SkillDiscoverySource[]
): boolean {
  return skills.some(
    (skill) => isOrchestrationSkill(skill) && agentReadsSkill(agent, skill, sources)
  )
}

export function sortOrchestrationAgents(agents: readonly TuiAgent[]): TuiAgent[] {
  const order = new Map<TuiAgent, number>()
  for (const [index, agent] of TUI_AGENT_AUTO_PICK_ORDER.entries()) {
    order.set(agent, index)
  }
  return [...agents].sort(
    (left, right) =>
      (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER)
  )
}

export function getOrchestrationSkillAgentStatuses(
  skills: readonly DiscoveredSkill[],
  detectedAgents: readonly TuiAgent[],
  sources: readonly SkillDiscoverySource[]
): OrchestrationSkillAgentStatus[] {
  return sortOrchestrationAgents(detectedAgents).map((agent) => ({
    agent,
    label: getAgentLabel(agent),
    installed: agentHasOrchestrationSkill(agent, skills, sources)
  }))
}

export type OrchestrationSkillPlanAgentStatus = OrchestrationSkillAgentStatus & {
  needsAttention?: boolean
}

function skillReadFailed(observed: BundledSkillObserved | undefined): boolean {
  return (
    observed?.kind === 'unreadable' ||
    (observed?.kind === 'folder' &&
      observed.entries.includes('SKILL.md:file') &&
      observed.skillDigest === null)
  )
}

/** Per planned agent, whether the orchestration skill is already readable there. */
export function getOrchestrationSkillPlanAgentStatuses(
  plan: BundledSkillPlan,
  skills: readonly DiscoveredSkill[],
  sources: readonly SkillDiscoverySource[]
): OrchestrationSkillPlanAgentStatus[] {
  const ops = plan.skills.find((skill) => skill.name === ORCHESTRATION_SKILL_NAME)?.ops ?? []
  const plannedAgents = sortOrchestrationAgents([...new Set(ops.flatMap((op) => op.agents))])
  const shared = ops.find((op) => op.role === 'shared')?.observed
  const readableShared = shared?.kind === 'folder' && shared.skillDigest !== null
  return plannedAgents.map((agent) => {
    const agentOps = ops.filter((op) => op.agents.some((provider) => provider === agent))
    // The plan maps Codex only to the shared root; a copy it already reads ($CODEX_HOME/skills) counts.
    const installed =
      agentHasOrchestrationSkill(agent, skills, sources) ||
      agentOps.some(
        (op) =>
          (op.kind === 'keep' && (op.observed.kind !== 'link' || readableShared)) ||
          (op.observed.kind === 'folder' && op.observed.skillDigest !== null) ||
          (op.observed.kind === 'link' && op.reason === 'shared-not-current' && readableShared)
      )
    return {
      agent,
      label: getAgentLabel(agent),
      installed,
      needsAttention:
        !installed &&
        agentOps.some(
          (op) =>
            skillReadFailed(op.observed) ||
            (op.observed.kind === 'link' &&
              op.reason === 'shared-not-current' &&
              skillReadFailed(shared))
        )
    }
  })
}
