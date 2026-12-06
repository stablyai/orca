import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  DiscoveredSkill,
  SkillDiscoverySource,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { agentReadsSkill } from '@/lib/skills/agent-skill-coverage'
import { isClaudeDesktopSyncedSkill } from './installed-agent-skill-verdict'

export type InstalledAgentSkillMatchOptions = {
  agent?: TuiAgent
  sources?: readonly SkillDiscoverySource[]
  sourceKinds?: readonly SkillSourceKind[]
}

export function normalizeSkillName(value: string): string {
  return value.trim().toLowerCase()
}

function basenameFromPath(pathValue: string): string {
  return pathValue.split(/[\\/]/).findLast(Boolean) ?? pathValue
}

export function findInstalledAgentSkillsNamed(
  skills: readonly DiscoveredSkill[],
  skillNames: readonly string[],
  options: InstalledAgentSkillMatchOptions = {}
): DiscoveredSkill[] {
  const expected = new Set(skillNames.map(normalizeSkillName))
  const seen = new Set<string>()
  const matched: DiscoveredSkill[] = []
  for (const skill of skills) {
    if (seen.has(skill.id)) {
      continue
    }
    if (options.agent && !agentReadsSkill(options.agent, skill, options.sources ?? [])) {
      continue
    }
    if (!skill.installed || isClaudeDesktopSyncedSkill(skill)) {
      continue
    }
    if (options.sourceKinds && !options.sourceKinds.includes(skill.sourceKind)) {
      continue
    }
    const matchesName =
      expected.has(normalizeSkillName(skill.name)) ||
      (skill.bundledName !== undefined && expected.has(normalizeSkillName(skill.bundledName))) ||
      expected.has(normalizeSkillName(basenameFromPath(skill.directoryPath)))
    if (matchesName) {
      seen.add(skill.id)
      matched.push(skill)
    }
  }
  return matched
}

export function hasInstalledAgentSkill(
  skills: readonly DiscoveredSkill[],
  skillName: string,
  options: InstalledAgentSkillMatchOptions = {}
): boolean {
  return hasInstalledAgentSkillNamed(skills, [skillName], options)
}

export function hasInstalledAgentSkillNamed(
  skills: readonly DiscoveredSkill[],
  skillNames: readonly string[],
  options: InstalledAgentSkillMatchOptions = {}
): boolean {
  return findInstalledAgentSkillsNamed(skills, skillNames, options).length > 0
}
