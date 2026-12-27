import type { BundledSkillOp } from '../../../../shared/skills/bundled/bundled-skill-plan'
import {
  normalizeRuntimePathForComparison,
  resolveRuntimePath
} from '../../../../shared/file-access/cross-platform-path'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../shared/skills/discovery/skills'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { skillSourceOwner } from '#shared/skills/discovery/skill-source-owner'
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

/** The global install plan covers the shared folder. Codex also reads its own home. */
export function codexHomeOrchestrationSkill(
  skills: readonly DiscoveredSkill[],
  sources: readonly SkillDiscoverySource[]
): 'ready' | 'missing' | 'unknown' {
  const homes = sources.filter(
    (source) =>
      skillSourceOwner(source) === 'codex' &&
      source.sourceKind === 'home' &&
      source.readers !== 'borrowers'
  )
  const readable = homes.filter((source) => source.exists && !source.skippedReason)
  if (agentHasOrchestrationSkill('codex', skills, readable)) {
    return 'ready'
  }
  return homes.some((source) => source.skippedReason === 'unavailable') ? 'unknown' : 'missing'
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

/** A kept link to the shared copy is planned before that copy is written, so it may not read yet. */
export function keptSkillReadableNow(op: BundledSkillOp, shared?: BundledSkillOp): boolean {
  if (op.kind !== 'keep') {
    return false
  }
  if (op.observed.kind !== 'link' || !shared || shared.kind === 'keep') {
    return true
  }
  if (shared.observed.kind === 'folder' && shared.observed.skillDigest !== null) {
    return true
  }
  const target = resolveRuntimePath(`${op.path}/..`, op.observed.target)
  return (
    normalizeRuntimePathForComparison(target) !== normalizeRuntimePathForComparison(shared.path)
  )
}
