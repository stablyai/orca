import type {
  DiscoveredSkill,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  composeQuickOpenText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import { skillMatchesAgent } from './skill-agent-filter'

export type SkillsFilterState = {
  query: string
  sourceKind: SkillSourceKind | 'all'
  /** Owning agent id, or 'all'. Resolved from the root a skill was found in. */
  agent: string
}

export const SKILLS_FILTER_QUERY_MAX_BYTES = 2 * 1024

export function isSkillsFilterQueryTooLarge(
  query: string,
  maxBytes = SKILLS_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

// Fold final sigma without composing, so a decomposed name still matches an ASCII prefix.
const foldFinalSigma = (text: string): string => text.replaceAll('ς', 'σ')

function normalize(value: string): string {
  return foldFinalSigma(value.trim().toLowerCase())
}

// Keyed by the catalog's skill objects, so each name is composed once per load, not per keystroke.
const composedSkillNames = new WeakMap<DiscoveredSkill, string>()

function composedSkillName(skill: DiscoveredSkill): string {
  let composed = composedSkillNames.get(skill)
  if (composed === undefined) {
    composed = foldFinalSigma(composeQuickOpenText(skill.name.toLowerCase()))
    composedSkillNames.set(skill, composed)
  }
  return composed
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
  // Why: macOS can store a skill folder's name decomposed (NFD) while typed text is composed (NFC).
  const { composed: composedQuery } = toComposedSearchQuery(query)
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
    const haystack = foldFinalSigma(
      [
        skill.name,
        skill.description ?? '',
        // Search what the row shows: the translated source label.
        sourceLabels.get(skill.sourceLabel) ?? skill.sourceLabel,
        skill.directoryPath,
        skill.providers.join(' ')
      ]
        .join(' ')
        .toLowerCase()
    )
    return (
      haystack.includes(query) ||
      (composedQuery !== null && composedSkillName(skill).includes(composedQuery))
    )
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
