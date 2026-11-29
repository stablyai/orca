import {
  AGENT_SKILL_SELECTOR_AMBIGUOUS_CODE,
  AGENT_SKILL_SELECTOR_NOT_FOUND_CODE,
  AgentSkillSharingError
} from '../../../shared/skills/sharing/agent-skill-sharing-contract'
import type { DiscoveredSkill } from '../../../shared/skills/discovery/skills'

export function selectDiscoveredSkills(
  skills: readonly DiscoveredSkill[],
  selectors: readonly string[]
): DiscoveredSkill[] {
  const selected = new Map<string, DiscoveredSkill>()
  // Index only requested selectors: discovery may be huge while typical requests select one or two.
  const requested = new Set(selectors)
  const byId = new Map<string, DiscoveredSkill>()
  const discoveredByName = new Map<string, DiscoveredSkill[]>()
  for (const skill of skills) {
    // Retain first-match semantics for duplicate ids.
    if (requested.has(skill.id) && !byId.has(skill.id)) {
      byId.set(skill.id, skill)
    }
    if (!requested.has(skill.name)) {
      continue
    }
    const named = discoveredByName.get(skill.name)
    if (named) {
      named.push(skill)
    } else {
      discoveredByName.set(skill.name, [skill])
    }
  }
  for (const selector of selectors) {
    const exactId = byId.get(selector)
    if (exactId) {
      selected.set(exactId.id, exactId)
      continue
    }
    const named = discoveredByName.get(selector) ?? []
    if (named.length === 0) {
      throw new AgentSkillSharingError(
        AGENT_SKILL_SELECTOR_NOT_FOUND_CODE,
        `Installed skill "${selector}" was not found. Run \`kairo skills installed\` to list valid selectors.`,
        { selector }
      )
    }
    if (named.length > 1) {
      throw new AgentSkillSharingError(
        AGENT_SKILL_SELECTOR_AMBIGUOUS_CODE,
        `More than one installed skill is named "${selector}". Use its discovery ID from \`kairo skills installed\`.`,
        { selector, matchingIds: named.map((skill) => skill.id) }
      )
    }
    selected.set(named[0].id, named[0])
  }
  const values = [...selected.values()]
  const byName = new Map<string, DiscoveredSkill[]>()
  for (const skill of values) {
    const named = byName.get(skill.name)
    if (named) {
      named.push(skill)
    } else {
      byName.set(skill.name, [skill])
    }
  }
  const collision = [...byName.entries()].find(([, named]) => named.length > 1)
  if (collision) {
    throw new AgentSkillSharingError(
      AGENT_SKILL_SELECTOR_AMBIGUOUS_CODE,
      `The selected skills include more than one installed skill named "${collision[0]}". Publish them in separate bundles.`,
      { selector: collision[0], matchingIds: collision[1].map((skill) => skill.id) }
    )
  }
  return values
}
