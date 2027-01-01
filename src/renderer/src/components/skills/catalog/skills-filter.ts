import type { DiscoveredSkill, SkillSourceKind } from '#shared/skills/discovery/skills'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { skillMatchesAgent, type SkillAgentOption } from './skill-agent-filter'

export type SkillsFilterState = {
  query: string
  sourceKind: SkillSourceKind | 'all'
  /** Owning agent id, or 'all'. Resolved from the root a skill was found in. */
  agent: string
}

const SKILLS_FILTER_QUERY_MAX_BYTES = 2 * 1024

function isSkillsFilterQueryTooLarge(
  query: string,
  maxBytes = SKILLS_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

function normalize(value: string): string {
  return foldSearchText(value.trim())
}

export function filterSkills(
  skills: readonly DiscoveredSkill[],
  filters: SkillsFilterState,
  agentByRootPath: ReadonlyMap<string, string> = new Map(),
  sourceLabels: ReadonlyMap<string, string> = new Map()
): DiscoveredSkill[] {
  if (isSkillsFilterQueryTooLarge(filters.query)) {
    return []
  }
  const query = normalize(filters.query)
  // Why: macOS can store names and paths decomposed (NFD) while typed text is composed (NFC).
  const searchQuery = toComposedSearchQuery(query)
  return skills.filter((skill) => {
    if (filters.sourceKind !== 'all' && skill.sourceKind !== filters.sourceKind) {
      return false
    }
    if (!skillMatchesAgent(skill, filters.agent, agentByRootPath)) {
      return false
    }
    if (!query) {
      return true
    }
    const haystack = foldSearchText(
      [
        skill.name,
        skill.description ?? '',
        // Search what the row shows: the translated source label.
        sourceLabels.get(skill.sourceLabel) ?? skill.sourceLabel,
        skill.directoryPath,
        skill.providers.join(' ')
      ].join(' ')
    )
    return includesComposedSearchText(haystack, searchQuery)
  })
}

export function countSkillsBySource(
  skills: readonly DiscoveredSkill[]
): Record<SkillSourceKind, number> {
  return skills.reduce<Record<SkillSourceKind, number>>(
    (counts, skill) => {
      counts[skill.sourceKind] += 1
      return counts
    },
    { home: 0, repo: 0, bundled: 0, plugin: 0 }
  )
}

/** An agent whose last skill is gone has no menu option, so it cannot stay the active filter. */
export function activeSkillsFilters(
  filters: SkillsFilterState,
  agentOptions: readonly SkillAgentOption[]
): SkillsFilterState {
  return filters.agent === 'all' || agentOptions.some((option) => option.id === filters.agent)
    ? filters
    : { ...filters, agent: 'all' }
}
